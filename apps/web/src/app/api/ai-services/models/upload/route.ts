import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  BACKUPS_DIR,
  MANIFEST_FILE,
  MODEL_DEFS,
  MODELS_DIR,
  ModelKey,
  RELOAD_SIGNAL,
  ensureStudioDirs,
  isValidModelKey,
  pruneOldBackupsForModel,
  requireAuth,
  runStudioInfer,
  sha256File,
} from '@/lib/training-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_ONNX_BYTES = 250 * 1024 * 1024; // 250 MB

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, false, 'ai_services.view');
  if (!auth.ok) {
    return NextResponse.json(
      { success: false, error: auth.error || 'غير مصرح بالوصول.' },
      { status: auth.status || 401 }
    );
  }

  let manifest: Record<string, any> = { models: {} };
  if (fs.existsSync(MANIFEST_FILE)) {
    try {
      manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
    } catch {}
  }

  const keys: ModelKey[] = ['face_mask', 'gloves', 'phone'];
  const items = keys.map((key) => {
    const def = MODEL_DEFS[key];
    const onnxPath = path.join(MODELS_DIR, def.onnxName);
    const exists = fs.existsSync(onnxPath);
    const stat = exists ? fs.statSync(onnxPath) : null;
    const mEntry = manifest?.models?.[key] || {};

    return {
      key,
      onnxName: def.onnxName,
      exists,
      sizeBytes: stat ? stat.size : 0,
      sizeMB: stat ? Number((stat.size / (1024 * 1024)).toFixed(2)) : 0,
      updatedAt: mEntry.updatedAt || (stat ? stat.mtime.toISOString() : null),
      sha256Short: exists ? sha256File(onnxPath).slice(0, 12) : null,
      source: mEntry.source || (mEntry.studioTrained ? 'studio' : 'default'),
    };
  });

  return NextResponse.json({ success: true, models: items });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, false, 'ai_services.manage');
  if (!auth.ok) {
    return NextResponse.json(
      { success: false, error: auth.error || 'ليس لديك صلاحية استبدال النماذج.' },
      { status: auth.status || 403 }
    );
  }

  ensureStudioDirs();
  fs.mkdirSync(MODELS_DIR, { recursive: true });

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ success: false, error: 'تعذر قراءة ملف المودل المرفوع.' }, { status: 400 });
  }

  const modelKeyRaw = String(formData.get('modelKey') || '').trim();
  if (!isValidModelKey(modelKeyRaw)) {
    return NextResponse.json({ success: false, error: 'نوع المودل غير صالح.' }, { status: 400 });
  }
  const modelKey: ModelKey = modelKeyRaw;
  const def = MODEL_DEFS[modelKey];

  const file = formData.get('file');
  if (!file || !(file instanceof File)) {
    return NextResponse.json({ success: false, error: 'يرجى اختيار ملف .onnx أولاً.' }, { status: 400 });
  }

  const origName = file.name || '';
  if (!origName.toLowerCase().endsWith('.onnx')) {
    return NextResponse.json(
      { success: false, error: 'يجب أن يكون الملف بصيغة .onnx فقط.' },
      { status: 400 }
    );
  }

  if (file.size < 1024) {
    return NextResponse.json({ success: false, error: 'ملف المودل صغير جداً أو تالف.' }, { status: 400 });
  }
  if (file.size > MAX_ONNX_BYTES) {
    return NextResponse.json(
      { success: false, error: 'حجم الملف يتجاوز الحد الأقصى المسموح به (250 MB).' },
      { status: 400 }
    );
  }

  const token = crypto.randomBytes(6).toString('hex');
  const tmpPath = path.join(os.tmpdir(), `upload_${modelKey}_${token}.onnx`);
  const targetPath = path.join(MODELS_DIR, def.onnxName);
  const stagedPath = `${targetPath}.tmp_${token}`;

  const cleanupTmp = () => {
    for (const p of [tmpPath, stagedPath]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {}
    }
  };

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    fs.writeFileSync(tmpPath, buffer);

    // Validate the uploaded ONNX with onnxruntime-node before touching production
    let validation: any = null;
    try {
      validation = await runStudioInfer(['validate', tmpPath, modelKey]);
      if (validation && validation.ok === false) {
        cleanupTmp();
        return NextResponse.json(
          {
            success: false,
            error: `ملف الـ ONNX غير متوافق مع مودل ${def.enName}: ${validation.error || 'فشل التحقق'}`,
          },
          { status: 400 }
        );
      }
    } catch (valErr: any) {
      cleanupTmp();
      return NextResponse.json(
        {
          success: false,
          error: `تعذر التحقق من ملف الـ ONNX المرفوع: ${valErr?.message || 'ملف غير صالح'}`,
        },
        { status: 400 }
      );
    }

    // Back up current production ONNX (keep ONLY the latest 1 backup per model)
    if (fs.existsSync(targetPath)) {
      const backupDir = path.join(BACKUPS_DIR, `${modelKey}_${Math.floor(Date.now() / 1000)}_manual`);
      fs.mkdirSync(backupDir, { recursive: true });
      fs.copyFileSync(targetPath, path.join(backupDir, def.onnxName));
      pruneOldBackupsForModel(modelKey, 1);
    }

    // Atomic swap into services/server-ai/models/<onnxName>
    fs.copyFileSync(tmpPath, stagedPath);
    fs.renameSync(stagedPath, targetPath);

    const newSha = sha256File(targetPath);
    const nowIso = new Date().toISOString();

    // Update studio_manifest.json atomically
    let manifest: Record<string, any> = { models: {} };
    if (fs.existsSync(MANIFEST_FILE)) {
      try {
        manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
      } catch {
        manifest = { models: {} };
      }
    }
    if (!manifest.models || typeof manifest.models !== 'object') {
      manifest.models = {};
    }
    const prevEntry = manifest.models[modelKey] || {};
    manifest.models[modelKey] = {
      ...prevEntry,
      studioTrained: true,
      source: 'manual_upload',
      uploadedFileName: origName,
      updatedAt: nowIso,
      sha256: newSha,
    };
    const manifestTmp = `${MANIFEST_FILE}.tmp_${token}`;
    fs.writeFileSync(manifestTmp, JSON.stringify(manifest, null, 2), 'utf8');
    fs.renameSync(manifestTmp, MANIFEST_FILE);

    // Signal live server-ai detector to hot-reload models immediately
    fs.writeFileSync(RELOAD_SIGNAL, nowIso, 'utf8');

    cleanupTmp();

    return NextResponse.json({
      success: true,
      message: `تم استبدال مودل ${def.titleAr} بنجاح وتفعيله فوراً على محرك الذكاء الاصطناعي.`,
      modelKey,
      onnxName: def.onnxName,
      sizeMB: Number((buffer.length / (1024 * 1024)).toFixed(2)),
      sha256Short: newSha.slice(0, 12),
      updatedAt: nowIso,
    });
  } catch (err: any) {
    cleanupTmp();
    console.error('[ai-services/models/upload] failed:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'حدث خطأ أثناء رفع واستبدال ملف المودل.' },
      { status: 500 }
    );
  }
}
