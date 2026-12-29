import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { NextRequest, NextResponse } from 'next/server';
import { readActiveLock, requireAuth } from '@/lib/training-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const execFileAsync = promisify(execFile);
const GO_API_BASE = process.env.INTERNAL_API_URL || 'http://127.0.0.1:8080/api/v1';

function readTailLines(filePath: string, maxLines = 80): string[] {
  if (!filePath || !fs.existsSync(filePath)) return [];
  try {
    const stat = fs.statSync(filePath);
    const readSize = Math.min(stat.size, 64 * 1024);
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

async function getDiskUsage(): Promise<{ totalBytes: number; usedBytes: number; availBytes: number; percent: number } | null> {
  try {
    const { stdout } = await execFileAsync('df', ['-B1', '/'], { timeout: 3000 });
    const lines = stdout.trim().split(/\r?\n/);
    if (lines.length < 2) return null;
    const parts = lines[1].trim().split(/\s+/);
    const totalBytes = Number(parts[1]) || 0;
    const usedBytes = Number(parts[2]) || 0;
    const availBytes = Number(parts[3]) || 0;
    const percent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;
    return { totalBytes, usedBytes, availBytes, percent };
  } catch {
    return null;
  }
}

async function getPm2Processes(): Promise<{
  available: boolean;
  processes: Array<{
    id: number;
    name: string;
    status: string;
    pid: number;
    cpu: number;
    memoryMB: number;
    uptimeMs: number;
    restarts: number;
    outLogPath: string;
    errLogPath: string;
  }>;
}> {
  try {
    const { stdout } = await execFileAsync('pm2', ['jlist'], {
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const raw = JSON.parse(stdout || '[]');
    if (!Array.isArray(raw)) return { available: true, processes: [] };

    const processes = raw.map((p: any) => {
      const env = p?.pm2_env || {};
      const monit = p?.monit || {};
      const status = env.status || 'unknown';
      const pmUptime = Number(env.pm_uptime || 0);
      const uptimeMs = status === 'online' && pmUptime > 0 ? Math.max(0, Date.now() - pmUptime) : 0;
      return {
        id: Number(p?.pm_id ?? -1),
        name: String(p?.name || ''),
        status,
        pid: Number(p?.pid || 0),
        cpu: Number(monit.cpu || 0),
        memoryMB: Number(((Number(monit.memory || 0)) / (1024 * 1024)).toFixed(1)),
        uptimeMs,
        restarts: Number(env.restart_time || 0),
        outLogPath: String(env.pm_out_log_path || ''),
        errLogPath: String(env.pm_err_log_path || ''),
      };
    });

    return { available: true, processes };
  } catch {
    return { available: false, processes: [] };
  }
}

async function checkServicePing(url: string): Promise<{ ok: boolean; latencyMs: number }> {
  const t0 = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    return { ok: res.ok, latencyMs: Date.now() - t0 };
  } catch {
    return { ok: false, latencyMs: Date.now() - t0 };
  }
}

async function checkRedis(): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('redis-cli', ['ping'], { timeout: 2000 });
    return stdout.trim().toUpperCase() === 'PONG';
  } catch {
    return false;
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

  const authHeader = req.headers.get('authorization') || '';

  const [disk, pm2Data, apiHealth, mediamtxHealth, redisOk, detStatsRes] = await Promise.all([
    getDiskUsage(),
    getPm2Processes(),
    checkServicePing('http://127.0.0.1:8080/health'),
    checkServicePing('http://127.0.0.1:9997/v3/paths/list'),
    checkRedis(),
    fetch(`${GO_API_BASE}/detections/stats`, {
      headers: { Authorization: authHeader },
      cache: 'no-store',
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ]);

  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const loadAvg = os.loadavg();
  const cpuCount = os.cpus()?.length || 1;

  // Parse recent AI sweep & alerts from saqr-ai log
  const aiProc = pm2Data.processes.find((p) => p.name === 'saqr-ai');
  const aiOutPath = aiProc?.outLogPath || path.join(os.homedir(), '.pm2', 'logs', 'saqr-ai-out.log');
  const aiLines = readTailLines(aiOutPath, 100);

  let latestSweep: string | null = null;
  const recentAlerts: string[] = [];
  for (let i = aiLines.length - 1; i >= 0; i--) {
    const line = aiLines[i];
    if (!latestSweep && line.includes('Sweep #')) {
      latestSweep = line;
    }
    if (line.includes('Alert logged:') && recentAlerts.length < 8) {
      recentAlerts.push(line);
    }
  }

  const activeTraining = readActiveLock();

  return NextResponse.json({
    success: true,
    timestamp: new Date().toISOString(),
    host: {
      hostname: os.hostname(),
      platform: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      nodeVersion: process.version,
      uptimeSeconds: Math.floor(os.uptime()),
      cpuCores: cpuCount,
      loadAvg: loadAvg.map((v) => Number(v.toFixed(2))),
      memory: {
        totalGB: Number((totalMem / 1024 ** 3).toFixed(2)),
        usedGB: Number((usedMem / 1024 ** 3).toFixed(2)),
        freeGB: Number((freeMem / 1024 ** 3).toFixed(2)),
        percent: totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0,
      },
      disk: disk
        ? {
            totalGB: Number((disk.totalBytes / 1024 ** 3).toFixed(1)),
            usedGB: Number((disk.usedBytes / 1024 ** 3).toFixed(1)),
            availGB: Number((disk.availBytes / 1024 ** 3).toFixed(1)),
            percent: disk.percent,
          }
        : null,
    },
    servicesHealth: {
      goApi: apiHealth,
      redis: redisOk,
      mediamtx: mediamtxHealth,
      trainingActive: activeTraining.locked,
      trainingJobId: activeTraining.jobId || null,
    },
    detectionStats: detStatsRes?.data || null,
    pm2: {
      available: pm2Data.available,
      processes: pm2Data.processes.map(({ outLogPath, errLogPath, ...rest }) => rest),
    },
    aiStatus: {
      latestSweep,
      recentAlerts,
    },
  });
}
