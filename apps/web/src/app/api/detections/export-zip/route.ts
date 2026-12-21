import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { NextRequest, NextResponse } from 'next/server';
import { SAQR_ROOT, requireAuth } from '@/lib/training-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const execFileAsync = promisify(execFile);

const GO_API_BASE = process.env.INTERNAL_API_URL || 'http://127.0.0.1:8080/api/v1';
const SNAPSHOT_ROOT = process.env.SNAPSHOT_STORAGE_DIR || path.join(SAQR_ROOT, 'storage', 'snapshots');

type FolderKey = 'face_mask' | 'gloves' | 'phone' | 'other';
type StatusFolder = 'confirmed' | 'false_positive' | 'unreviewed';

function resolveStatusFolder(feedbackType?: string): StatusFolder {
  if (feedbackType === 'verified_positive') return 'confirmed';
  if (feedbackType === 'false_positive') return 'false_positive';
  return 'unreviewed';
}

interface DetectionRow {
  id: string;
  type: string;
  snapshot_url?: string;
  metadata?: any;
  feedback_type?: string;
  camera_name?: string;
  branch_name?: string;
  detected_at?: string;
}

function findSnapshotFile(snapshotUrl?: string): { filePath: string; ext: '.jpg' | '.png' | '.webp'; cleanId: string } | null {
  if (!snapshotUrl) return null;
  const cleanId = path
    .basename(snapshotUrl.replace('/api/cameras/snapshot/', '').trim())
    .replace(/\.(jpg|jpeg|png|webp)$/i, '')
    .replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanId) return null;

  for (const sub of ['pinned', 'hot', 'warm']) {
    for (const ext of ['.jpg', '.webp', '.png'] as const) {
      const candidate = path.join(SNAPSHOT_ROOT, sub, `${cleanId}${ext}`);
      if (fs.existsSync(candidate)) {
        return { filePath: candidate, ext, cleanId };
      }
    }
  }
  return null;
}

function resolveModelFolder(row: DetectionRow): FolderKey {
  let meta: Record<string, any> = {};
  try {
    meta = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : (row.metadata || {});
  } catch {}

  const modelHint = String(meta.model || '').toLowerCase();
  const lowerType = String(row.type || '').toLowerCase();

  if (modelHint === 'face_mask' || lowerType.includes('كمام') || lowerType.includes('mask')) {
    return 'face_mask';
  }
  if (modelHint === 'gloves' || lowerType.includes('قفاز') || lowerType.includes('يد مكشوفة') || lowerType.includes('glove')) {
    return 'gloves';
  }
  if (modelHint === 'phone' || lowerType.includes('هاتف') || lowerType.includes('phone')) {
    return 'phone';
  }
  return 'other';
}

function sanitizePart(val?: string, maxLen = 28): string {
  if (!val) return '';
  return String(val)
    .trim()
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, maxLen);
}

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, false, 'detections.export_zip');
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error || 'غير مصرح بالوصول.' }, { status: auth.status || 401 });
  }

  const authHeader = req.headers.get('authorization') || '';
  const { searchParams } = new URL(req.url);
  const fromDate = searchParams.get('from') || '';
  const toDate = searchParams.get('to') || '';
  const feedbackFilter = searchParams.get('feedback') || 'all';

  // Fetch all detections for this company using pagination
  const pageSize = 5000;
  const maxRows = 25000;
  const allDetections: DetectionRow[] = [];

  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const qp = new URLSearchParams();
    qp.set('from', /^\d{4}-\d{2}-\d{2}$/.test(fromDate) ? `${fromDate}T00:00:00+02:00` : '2020-01-01T00:00:00Z');
    if (/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      qp.set('to', `${toDate}T23:59:59+02:00`);
    }
    qp.set('limit', String(pageSize));
    qp.set('offset', String(offset));

    const detRes = await fetch(`${GO_API_BASE}/detections?${qp.toString()}`, {
      headers: { Authorization: authHeader },
      cache: 'no-store',
    });
    if (!detRes.ok) {
      return NextResponse.json({ success: false, error: 'تعذر جلب سجل الرصد من الخادم.' }, { status: 502 });
    }
    const detJson = await detRes.json();
    const page: DetectionRow[] = Array.isArray(detJson?.data) ? detJson.data : [];
    allDetections.push(...page);
    if (page.length < pageSize) break;
  }

  const filtered = allDetections.filter((d) => {
    if (feedbackFilter === 'all') return true;
    const fb = d.feedback_type || 'unreviewed';
    return fb === feedbackFilter;
  });

  const entries: Array<{ src: string; arc: string }> = [];
  const seenPerFolder = new Set<string>();
  const counts: Record<FolderKey, Record<StatusFolder, number>> = {
    face_mask: { confirmed: 0, false_positive: 0, unreviewed: 0 },
    gloves: { confirmed: 0, false_positive: 0, unreviewed: 0 },
    phone: { confirmed: 0, false_positive: 0, unreviewed: 0 },
    other: { confirmed: 0, false_positive: 0, unreviewed: 0 },
  };

  for (const row of filtered) {
    const snap = findSnapshotFile(row.snapshot_url);
    if (!snap) continue;

    const folder = resolveModelFolder(row);
    const statusFolder = resolveStatusFolder(row.feedback_type);
    const dedupeKey = `${folder}/${statusFolder}:${snap.filePath}`;
    if (seenPerFolder.has(dedupeKey)) continue;
    seenPerFolder.add(dedupeKey);

    const datePart = row.detected_at ? sanitizePart(row.detected_at.slice(0, 10), 10) : '';
    const camPart = sanitizePart(row.camera_name, 20);
    const shortId = sanitizePart(row.id?.slice(0, 8), 8) || snap.cleanId.slice(0, 8);
    const fileName = [datePart, camPart, shortId].filter(Boolean).join('_') + snap.ext;

    entries.push({
      src: snap.filePath,
      arc: `${folder}/${statusFolder}/${fileName}`,
    });
    counts[folder][statusFolder] += 1;
  }

  if (entries.length === 0) {
    return NextResponse.json(
      { success: false, error: 'لا توجد صور رصد متاحة على السيرفر حالياً للتنزيل.' },
      { status: 404 }
    );
  }

  const token = crypto.randomBytes(6).toString('hex');
  const tmpDir = os.tmpdir();
  const manifestPath = path.join(tmpDir, `det_export_${token}.json`);
  const zipPath = path.join(tmpDir, `det_export_${token}.zip`);

  const today = new Date().toISOString().slice(0, 10);
  const summary = {
    exported_at: new Date().toISOString(),
    total_images: entries.length,
    total_detections_scanned: filtered.length,
    folders: counts,
  };

  const cleanup = () => {
    for (const p of [manifestPath, zipPath]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {}
    }
  };

  try {
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ entries, summary }, null, 2),
      'utf8'
    );

    const pyScript = `
import json, sys, zipfile
manifest_path = sys.argv[1]
zip_path = sys.argv[2]
with open(manifest_path, 'r', encoding='utf-8') as f:
    data = json.load(f)
with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_STORED, allowZip64=True) as zf:
    zf.writestr('summary.json', json.dumps(data['summary'], ensure_ascii=False, indent=2))
    used = set()
    for item in data['entries']:
        arc = item['arc']
        if arc in used:
            base, dot, ext = arc.rpartition('.')
            idx = 2
            while f"{base}_{idx}.{ext}" in used:
                idx += 1
            arc = f"{base}_{idx}.{ext}"
        used.add(arc)
        zf.write(item['src'], arcname=arc)
`;

    await execFileAsync('python3', ['-c', pyScript, manifestPath, zipPath], {
      timeout: 120000,
    });

    const stat = fs.statSync(zipPath);
    const nodeStream = fs.createReadStream(zipPath);

    const webStream = new ReadableStream({
      start(controller) {
        nodeStream.on('data', (chunk) => controller.enqueue(chunk));
        nodeStream.on('end', () => {
          controller.close();
          cleanup();
        });
        nodeStream.on('error', (err) => {
          controller.error(err);
          cleanup();
        });
      },
      cancel() {
        nodeStream.destroy();
        cleanup();
      },
    });

    return new NextResponse(webStream, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="detections_images_${today}.zip"`,
        'Content-Length': String(stat.size),
        'Cache-Control': 'no-store',
        'X-Export-Count': String(entries.length),
      },
    });
  } catch (err: any) {
    cleanup();
    console.error('[export-zip] failed:', err);
    return NextResponse.json(
      { success: false, error: 'تعذر إنشاء الملف المضغوط. يرجى المحاولة مرة أخرى.' },
      { status: 500 }
    );
  }
}
