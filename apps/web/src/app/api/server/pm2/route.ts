import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/training-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const execFileAsync = promisify(execFile);

const ALLOWED_SERVICES = new Set(['saqr-ai', 'saqr-api', 'saqr-web', 'saqr-mediamtx']);
const ALLOWED_ACTIONS = new Set(['restart', 'stop', 'start']);

function readTail(filePath: string, maxLines: number): string[] {
  if (!filePath || !fs.existsSync(filePath)) return [];
  try {
    const stat = fs.statSync(filePath);
    const readSize = Math.min(stat.size, 96 * 1024);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(readSize);
    fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
    fs.closeSync(fd);
    return buf
      .toString('utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .slice(-maxLines);
  } catch {
    return [];
  }
}

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, false, 'server.manage');
  if (!auth.ok) {
    return NextResponse.json(
      { success: false, error: auth.error || 'غير مصرح بالوصول.' },
      { status: auth.status || 403 }
    );
  }

  const service = req.nextUrl.searchParams.get('service') || 'saqr-ai';
  if (!ALLOWED_SERVICES.has(service)) {
    return NextResponse.json({ success: false, error: 'اسم الخدمة غير مسموح به.' }, { status: 400 });
  }

  const linesCount = Math.min(200, Math.max(20, parseInt(req.nextUrl.searchParams.get('lines') || '80', 10) || 80));

  let outPath = path.join(os.homedir(), '.pm2', 'logs', `${service}-out.log`);
  let errPath = path.join(os.homedir(), '.pm2', 'logs', `${service}-error.log`);

  try {
    const { stdout } = await execFileAsync('pm2', ['jlist'], { timeout: 4000, maxBuffer: 4 * 1024 * 1024 });
    const list = JSON.parse(stdout || '[]');
    const found = Array.isArray(list) ? list.find((p: any) => p?.name === service) : null;
    if (found?.pm2_env?.pm_out_log_path) outPath = found.pm2_env.pm_out_log_path;
    if (found?.pm2_env?.pm_err_log_path) errPath = found.pm2_env.pm_err_log_path;
  } catch {}

  return NextResponse.json({
    success: true,
    service,
    outLines: readTail(outPath, linesCount),
    errLines: readTail(errPath, Math.min(60, linesCount)),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, false, 'server.manage');
  if (!auth.ok) {
    return NextResponse.json(
      { success: false, error: auth.error || 'ليس لديك صلاحية التحكم في السيرفر.' },
      { status: auth.status || 403 }
    );
  }

  let body: { service?: string; action?: string } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: 'بيانات الطلب غير صالحة.' }, { status: 400 });
  }

  const service = String(body.service || '').trim();
  const action = String(body.action || '').trim();

  if (!ALLOWED_SERVICES.has(service)) {
    return NextResponse.json({ success: false, error: 'الخدمة المطلوبة غير مسموح بها.' }, { status: 400 });
  }
  if (!ALLOWED_ACTIONS.has(action)) {
    return NextResponse.json({ success: false, error: 'الإجراء المطلوب غير مدعوم.' }, { status: 400 });
  }

  // Prevent locking out the dashboard by stopping web or api
  if (action === 'stop' && (service === 'saqr-web' || service === 'saqr-api')) {
    return NextResponse.json(
      { success: false, error: `لا يمكن إيقاف ${service} من الواجهة لمنع انقطاع لوحة التحكم — استخدم إعادة التشغيل فقط.` },
      { status: 400 }
    );
  }

  // Self-restart saqr-web asynchronously after sending HTTP 200 response
  if (service === 'saqr-web' && action === 'restart') {
    setTimeout(() => {
      try {
        const child = spawn('pm2', ['restart', 'saqr-web', '--update-env'], {
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
      } catch {}
    }, 400);

    return NextResponse.json({
      success: true,
      message: 'جاري إعادة تشغيل واجهة الويب (saqr-web)... ستعود للعمل خلال ~5 ثوانٍ.',
    });
  }

  try {
    const args = action === 'restart' ? ['restart', service, '--update-env'] : [action, service];
    await execFileAsync('pm2', args, { timeout: 15000 });
    return NextResponse.json({
      success: true,
      message:
        action === 'restart'
          ? `تمت إعادة تشغيل ${service} بنجاح.`
          : action === 'stop'
            ? `تم إيقاف ${service} مؤقتاً.`
            : `تم تشغيل ${service} بنجاح.`,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: `تعذر تنفيذ الأمر على ${service}: ${err?.message || 'خطأ غير معروف'}` },
      { status: 500 }
    );
  }
}
