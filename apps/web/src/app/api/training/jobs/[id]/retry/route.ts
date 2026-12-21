import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { NextRequest, NextResponse } from 'next/server';
import {
  JOBS_DIR,
  LOCK_FILE,
  PYTHON_BIN,
  SAQR_ROOT,
  TRAIN_SCRIPT,
  ensureStudioDirs,
  readActiveLock,
  reconcileJobState,
  requireAuth,
  sanitizeId,
} from '@/lib/training-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const auth = await requireAuth(req, false, 'training.run');
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error || 'غير مصرح بالدخول' }, { status: auth.status || 401 });
  }

  ensureStudioDirs();

  if (!fs.existsSync(PYTHON_BIN)) {
    return NextResponse.json(
      { success: false, error: 'بيئة التدريب (.venv) غير مثبتة على السيرفر.' },
      { status: 503 }
    );
  }

  const jobId = sanitizeId(params.id);
  if (!jobId) {
    return NextResponse.json({ success: false, error: 'معرف المهمة غير صالح' }, { status: 400 });
  }

  const jobDir = path.join(JOBS_DIR, jobId);
  const jobPath = path.join(jobDir, 'job.json');
  if (!fs.existsSync(jobPath)) {
    return NextResponse.json({ success: false, error: 'المهمة غير موجودة' }, { status: 404 });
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

  const job = reconcileJobState(jobPath);
  if (job.status === 'completed') {
    return NextResponse.json({ success: false, error: 'هذه المهمة مكتملة بالفعل.' }, { status: 400 });
  }

  const samplesDir = path.join(jobDir, 'samples');
  if (!fs.existsSync(samplesDir)) {
    return NextResponse.json({ success: false, error: 'ملفات العينات لهذه المهمة غير موجودة.' }, { status: 400 });
  }

  const retryCount = Number(job.retryCount || 0) + 1;
  const logPath = path.join(jobDir, 'train.log');
  fs.appendFileSync(
    logPath,
    `\n========== [RETRY #${retryCount} at ${new Date().toISOString()}] ==========\n`,
    'utf8'
  );

  const logFd = fs.openSync(logPath, 'a');
  const child = spawn(PYTHON_BIN, ['-u', TRAIN_SCRIPT, '--job-id', jobId], {
    cwd: SAQR_ROOT,
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  fs.closeSync(logFd);

  if (!child.pid) {
    return NextResponse.json({ success: false, error: 'تعذر إعادة تشغيل عملية التدريب' }, { status: 500 });
  }

  job.status = 'queued';
  job.error = '';
  job.retryCount = retryCount;
  job.pid = child.pid;
  job.updatedAt = new Date().toISOString();
  fs.writeFileSync(jobPath, JSON.stringify(job, null, 2), 'utf8');
  fs.writeFileSync(
    LOCK_FILE,
    JSON.stringify({ jobId, pid: child.pid, createdAt: job.updatedAt }),
    'utf8'
  );
  child.unref();

  return NextResponse.json({ success: true, jobId, job }, { status: 202 });
}
