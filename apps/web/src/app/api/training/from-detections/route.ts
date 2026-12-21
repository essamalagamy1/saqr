import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawn } from 'child_process';
import { NextRequest, NextResponse } from 'next/server';
import {
  JOBS_DIR,
  LOCK_FILE,
  MODEL_DEFS,
  ModelKey,
  PYTHON_BIN,
  SAQR_ROOT,
  ensureStudioDirs,
  readActiveLock,
  requireAuth,
} from '@/lib/training-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const GO_API_BASE = process.env.INTERNAL_API_URL || 'http://127.0.0.1:8080/api/v1';
const SNAPSHOT_ROOT = process.env.SNAPSHOT_STORAGE_DIR || path.join(SAQR_ROOT, 'storage', 'snapshots');
const QUEUE_RUNNER = path.join(SAQR_ROOT, 'scripts', 'run_training_queue.js');

interface DetectionRow {
  id: string;
  type: string;
  snapshot_url?: string;
  bounding_boxes?: any;
  metadata?: any;
  feedback_type?: string;
  review_notes?: string;
  camera_name?: string;
  branch_name?: string;
}

function findSnapshotFile(snapshotUrl?: string): { filePath: string; ext: '.jpg' | '.png' | '.webp' } | null {
  if (!snapshotUrl) return null;
  const cleanId = path.basename(snapshotUrl.replace('/api/cameras/snapshot/', '').trim()).replace(/\.(jpg|jpeg|png|webp)$/i, '');
  if (!cleanId) return null;

  for (const sub of ['pinned', 'hot', 'warm']) {
    for (const ext of ['.jpg', '.webp', '.png'] as const) {
      const candidate = path.join(SNAPSHOT_ROOT, sub, `${cleanId}${ext}`);
      if (fs.existsSync(candidate)) {
        return { filePath: candidate, ext };
      }
    }
  }
  return null;
}

function resolveModelAndClass(row: DetectionRow): { modelKey: ModelKey; classId: number } | null {
  let meta: Record<string, any> = {};
  try {
    meta = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : (row.metadata || {});
  } catch {}

  const modelHint = String(meta.model || '').toLowerCase();
  const statusHint = String(meta.status || '').toUpperCase();
  const lowerType = String(row.type || '').toLowerCase();

  if (modelHint === 'face_mask' || lowerType.includes('كمام') || lowerType.includes('mask')) {
    const classId =
      statusHint === 'INCORRECT_MASK' || lowerType.includes('غير صحيح') || lowerType.includes('incorrect')
        ? 2
        : 1;
    return { modelKey: 'face_mask', classId };
  }
  if (modelHint === 'gloves' || lowerType.includes('قفاز') || lowerType.includes('يد مكشوفة') || lowerType.includes('glove')) {
    return { modelKey: 'gloves', classId: 1 };
  }
  if (modelHint === 'phone' || lowerType.includes('هاتف') || lowerType.includes('phone')) {
    return { modelKey: 'phone', classId: 0 };
  }
  return null;
}

function parseBoxes(rawBoxes: any, classId: number): Array<{ classId: number; x: number; y: number; width: number; height: number }> {
  let arr: any[] = [];
  try {
    arr = typeof rawBoxes === 'string' ? JSON.parse(rawBoxes) : (Array.isArray(rawBoxes) ? rawBoxes : []);
  } catch {
    arr = [];
  }
  const result: Array<{ classId: number; x: number; y: number; width: number; height: number }> = [];
  for (const b of arr) {
    const x = Number(b?.x);
    const y = Number(b?.y);
    const width = Number(b?.width);
    const height = Number(b?.height);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) continue;
    if (width <= 0.5 || height <= 0.5) continue;
    result.push({
      classId,
      x: Math.max(0, Math.min(100, x)),
      y: Math.max(0, Math.min(100, y)),
      width: Math.max(0.5, Math.min(100, width)),
      height: Math.max(0.5, Math.min(100, height)),
    });
  }
  return result;
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, false, 'training.run');
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error || 'غير مصرح بالوصول.' }, { status: auth.status || 401 });
  }

  ensureStudioDirs();

  if (!fs.existsSync(PYTHON_BIN)) {
    return NextResponse.json(
      {
        success: false,
        error: 'بيئة التدريب (.venv) غير مثبتة على السيرفر بعد. ثبّت حزم Python/Ultralytics أولاً أو استخدم دليل التدريب على Google Colab.',
      },
      { status: 503 }
    );
  }

  const currentLock = readActiveLock();
  if (currentLock.locked) {
    return NextResponse.json(
      {
        success: false,
        error: `توجد عملية تدريب نشطة حالياً (${currentLock.jobId}). انتظر اكتمالها أو قم بإلغائها أولاً.`,
        activeJobId: currentLock.jobId,
      },
      { status: 409 }
    );
  }

  let epochs = 15;
  let useReplay = true;
  let feedbackFilter: 'both' | 'verified_positive' | 'false_positive' = 'both';
  let fromDate = '';
  let toDate = '';
  try {
    const body = await req.json().catch(() => ({}));
    if (body?.epochs) {
      epochs = Math.min(30, Math.max(5, parseInt(String(body.epochs), 10) || 15));
    }
    if (typeof body?.useReplay === 'boolean') {
      useReplay = body.useReplay;
    }
    if (body?.feedbackFilter === 'verified_positive' || body?.feedbackFilter === 'false_positive' || body?.feedbackFilter === 'both') {
      feedbackFilter = body.feedbackFilter;
    }
    if (typeof body?.fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fromDate.trim())) {
      fromDate = body.fromDate.trim();
    }
    if (typeof body?.toDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.toDate.trim())) {
      toDate = body.toDate.trim();
    }
  } catch {}

  if (fromDate && toDate && fromDate > toDate) {
    return NextResponse.json(
      { success: false, error: 'تاريخ البداية لا يمكن أن يكون بعد تاريخ النهاية.' },
      { status: 400 }
    );
  }

  // Fetch reviewed detections for this company from Go API within selected date range
  const authHeader = req.headers.get('authorization') || '';
  const queryParams = new URLSearchParams();
  queryParams.set('from', fromDate ? `${fromDate}T00:00:00+02:00` : '2020-01-01T00:00:00Z');
  if (toDate) {
    queryParams.set('to', `${toDate}T23:59:59+02:00`);
  }

  const detRes = await fetch(`${GO_API_BASE}/detections?${queryParams.toString()}`, {
    headers: { Authorization: authHeader },
    cache: 'no-store',
  });
  if (!detRes.ok) {
    return NextResponse.json({ success: false, error: 'تعذر جلب سجل المخالفات المراجَعة من الخادم' }, { status: 502 });
  }
  const detJson = await detRes.json();
  const allDetections: DetectionRow[] = Array.isArray(detJson?.data) ? detJson.data : [];

  const reviewed = allDetections.filter((d) => {
    if (feedbackFilter === 'verified_positive') return d.feedback_type === 'verified_positive';
    if (feedbackFilter === 'false_positive') return d.feedback_type === 'false_positive';
    return d.feedback_type === 'verified_positive' || d.feedback_type === 'false_positive';
  });

  if (reviewed.length === 0) {
    return NextResponse.json(
      {
        success: false,
        error: 'لا توجد حالات رصد مطابقة للفترة والنوع المحددين. جرّب توسيع الفترة أو مراجعة الحالات أولاً.',
      },
      { status: 400 }
    );
  }

  // Group reviewed samples by modelKey (up to 60 samples per model)
  type PreparedSample = {
    filePath: string;
    ext: '.jpg' | '.png' | '.webp';
    originalName: string;
    notes: string;
    isNegative: boolean;
    boxes: Array<{ classId: number; x: number; y: number; width: number; height: number }>;
  };

  const grouped: Record<ModelKey, PreparedSample[]> = {
    face_mask: [],
    gloves: [],
    phone: [],
  };

  for (const row of reviewed) {
    const resolved = resolveModelAndClass(row);
    if (!resolved) continue;
    if (grouped[resolved.modelKey].length >= 60) continue;

    const snap = findSnapshotFile(row.snapshot_url);
    if (!snap) continue;

    const isNegative = row.feedback_type === 'false_positive';
    const boxes = isNegative ? [] : parseBoxes(row.bounding_boxes, resolved.classId);
    if (!isNegative && boxes.length === 0) continue;

    grouped[resolved.modelKey].push({
      filePath: snap.filePath,
      ext: snap.ext,
      originalName: `det_${row.id.slice(0, 8)}${snap.ext}`,
      notes: row.review_notes || `${row.branch_name || ''} ${row.camera_name || ''}`.trim(),
      isNegative,
      boxes,
    });
  }

  const activeModels = (['face_mask', 'gloves', 'phone'] as ModelKey[]).filter((k) => grouped[k].length > 0);
  if (activeModels.length === 0) {
    return NextResponse.json(
      {
        success: false,
        error: 'لم يتم العثور على صور صالحة مرتبطة بالحالات المراجَعة (تأكد من وجود اللقطات ومربعات التحديد).',
      },
      { status: 400 }
    );
  }

  const createdJobs: any[] = [];
  const jobIds: string[] = [];

  for (const modelKey of activeModels) {
    const samples = grouped[modelKey];
    const jobId = `job_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const jobDir = path.join(JOBS_DIR, jobId);
    const samplesDir = path.join(jobDir, 'samples');
    fs.mkdirSync(samplesDir, { recursive: true });

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const baseName = `img_${String(i + 1).padStart(3, '0')}`;
      const fileName = `${baseName}${s.ext}`;
      fs.copyFileSync(s.filePath, path.join(samplesDir, fileName));
      fs.writeFileSync(
        path.join(samplesDir, `${baseName}.meta.json`),
        JSON.stringify(
          {
            fileName,
            originalName: s.originalName,
            notes: s.notes,
            isNegative: s.isNegative,
            boxes: s.boxes,
          },
          null,
          2
        ),
        'utf8'
      );
    }

    const posCount = samples.filter((s) => !s.isNegative).length;
    const negCount = samples.filter((s) => s.isNegative).length;

    const filterLabel =
      feedbackFilter === 'verified_positive'
        ? 'المؤكد فقط'
        : feedbackFilter === 'false_positive'
          ? 'الإنذارات المصححة فقط'
          : 'المؤكد + الإنذارات المصححة';
    const rangeLabel = fromDate || toDate ? ` | الفترة: ${fromDate || 'البداية'} ← ${toDate || 'الآن'}` : ' | كل الفترات';

    const jobMeta = {
      jobId,
      modelKey,
      modelTitleAr: MODEL_DEFS[modelKey].titleAr,
      status: 'queued',
      epochs,
      useReplay,
      batchNotes: `تدريب من الرصد (${filterLabel}${rangeLabel}) — ${posCount} مؤكد، ${negCount} إنذار كاذب`,
      sampleCount: samples.length,
      negativeCount: negCount,
      boxCount: samples.reduce((acc, s) => acc + s.boxes.length, 0),
      notesCount: samples.filter((s) => s.notes.trim().length > 0).length,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      pid: null as number | null,
    };

    fs.writeFileSync(path.join(jobDir, 'job.json'), JSON.stringify(jobMeta, null, 2), 'utf8');
    createdJobs.push(jobMeta);
    jobIds.push(jobId);
  }

  // Acquire lock and spawn sequential queue runner
  const runner = spawn(process.execPath, [QUEUE_RUNNER, ...jobIds], {
    cwd: SAQR_ROOT,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, SAQR_ROOT, PYTHON_BIN },
  });

  if (!runner.pid) {
    return NextResponse.json({ success: false, error: 'تعذر تشغيل طابور التدريب التلقائي' }, { status: 500 });
  }

  fs.writeFileSync(
    LOCK_FILE,
    JSON.stringify({ jobId: jobIds[0], pid: runner.pid, createdAt: new Date().toISOString() }),
    'utf8'
  );
  runner.unref();

  return NextResponse.json(
    {
      success: true,
      primaryJobId: jobIds[0],
      jobs: createdJobs,
      message: `تم إطلاق التدريب التلقائي لـ ${createdJobs.length} نموذج من سجل الرصد بنجاح!`,
    },
    { status: 202 }
  );
}
