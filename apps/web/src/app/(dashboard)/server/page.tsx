'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  Server,
  Cpu,
  HardDrive,
  MemoryStick,
  Activity,
  RefreshCw,
  RotateCcw,
  Play,
  Square,
  Terminal,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Loader2,
  Clock,
  Radio,
  Database,
  BrainCircuit,
} from 'lucide-react';
import { getValidToken, redirectToLogin } from '@/lib/api';
import { PermissionGuard } from '@/components/auth/permission-guard';

interface Pm2Proc {
  id: number;
  name: string;
  status: string;
  pid: number;
  cpu: number;
  memoryMB: number;
  uptimeMs: number;
  restarts: number;
}

interface ServerStatusData {
  timestamp: string;
  host: {
    hostname: string;
    platform: string;
    arch: string;
    nodeVersion: string;
    uptimeSeconds: number;
    cpuCores: number;
    loadAvg: number[];
    memory: {
      totalGB: number;
      usedGB: number;
      freeGB: number;
      percent: number;
    };
    disk: {
      totalGB: number;
      usedGB: number;
      availGB: number;
      percent: number;
    } | null;
  };
  servicesHealth: {
    goApi: { ok: boolean; latencyMs: number };
    redis: boolean;
    mediamtx: { ok: boolean; latencyMs: number };
    trainingActive: boolean;
    trainingJobId: string | null;
  };
  detectionStats: {
    total_detections?: number;
    unread_detections?: number;
    active_cameras?: number;
    active_services?: number;
  } | null;
  pm2: {
    available: boolean;
    processes: Pm2Proc[];
  };
  aiStatus: {
    latestSweep: string | null;
    recentAlerts: string[];
  };
}

const SERVICE_LABELS: Record<string, string> = {
  'saqr-ai': 'محرك الذكاء الاصطناعي (YOLO26)',
  'saqr-api': 'خادم الـ API الرئيسي (Go Fiber)',
  'saqr-web': 'واجهة الداش بورد (Next.js)',
  'saqr-mediamtx': 'خادم البث المباشر (MediaMTX WebRTC)',
  'pm2-logrotate': 'تدوير وتنظيف اللوجات',
};

const CONTROLLABLE_SERVICES = new Set(['saqr-ai', 'saqr-api', 'saqr-web', 'saqr-mediamtx']);

function formatDuration(seconds: number): string {
  if (!seconds || seconds < 0) return '0s';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d > 0) return `${d}ي ${h}س`;
  if (h > 0) return `${h}س ${m}د`;
  if (m > 0) return `${m}د ${s}ث`;
  return `${s}ث`;
}

function ServerManagementContent() {
  const [data, setData] = useState<ServerStatusData | null>(null);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [actionBanner, setActionBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busyService, setBusyService] = useState<string | null>(null);

  // Logs viewer state
  const [selectedLogService, setSelectedLogService] = useState<string>('saqr-ai');
  const [logTab, setLogTab] = useState<'out' | 'err'>('out');
  const [outLines, setOutLines] = useState<string[]>([]);
  const [errLines, setErrLines] = useState<string[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const fetchStatus = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const token = await getValidToken();
      if (!token) {
        redirectToLogin();
        return;
      }
      const res = await fetch('/api/server/status', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (res.status === 401) {
        redirectToLogin();
        return;
      }
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'تعذر جلب حالة السيرفر.');
      }
      setData(json);
      setErrorMsg('');
    } catch (err: any) {
      setErrorMsg(err?.message || 'حدث خطأ أثناء الاتصال بالسيرفر.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const fetchLogs = useCallback(async (serviceName: string) => {
    setLoadingLogs(true);
    try {
      const token = await getValidToken();
      if (!token) return;
      const res = await fetch(`/api/server/pm2?service=${encodeURIComponent(serviceName)}&lines=80`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        setOutLines(Array.isArray(json.outLines) ? json.outLines : []);
        setErrLines(Array.isArray(json.errLines) ? json.errLines : []);
      }
    } catch {} finally {
      setLoadingLogs(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus(false);
    fetchLogs(selectedLogService);
  }, [fetchStatus, fetchLogs, selectedLogService]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = setInterval(() => {
      fetchStatus(true);
    }, 10000);
    return () => clearInterval(id);
  }, [autoRefresh, fetchStatus]);

  const handlePm2Action = async (service: string, action: 'restart' | 'stop' | 'start') => {
    if (busyService) return;
    const actionLabel = action === 'restart' ? 'إعادة تشغيل' : action === 'stop' ? 'إيقاف' : 'تشغيل';
    if (!confirm(`هل تريد ${actionLabel} الخدمة "${service}"؟`)) return;

    setBusyService(`${service}:${action}`);
    setActionBanner(null);
    try {
      const token = await getValidToken();
      if (!token) {
        redirectToLogin();
        return;
      }
      const res = await fetch('/api/server/pm2', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ service, action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || `فشل ${actionLabel} الخدمة.`);
      }
      setActionBanner({ type: 'ok', text: json.message || `تم ${actionLabel} ${service} بنجاح.` });

      const delay = service === 'saqr-web' ? 5000 : 1500;
      setTimeout(() => {
        fetchStatus(true);
        if (selectedLogService === service) fetchLogs(service);
      }, delay);
    } catch (err: any) {
      setActionBanner({ type: 'err', text: err?.message || 'حدث خطأ أثناء تنفيذ الأمر.' });
    } finally {
      setBusyService(null);
    }
  };

  const loadPercent = data
    ? Math.min(100, Math.round(((data.host.loadAvg[0] || 0) / Math.max(1, data.host.cpuCores)) * 100))
    : 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-white flex items-center gap-2">
              <Server className="h-5 w-5 text-sky-400" />
              إدارة ومراقبة السيرفر (PM2 & Health)
            </h1>
            {data?.host?.hostname && (
              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                {data.host.hostname}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-400">
            متابعة موارد الخادم، حالة عمليات PM2، دورات رصد الذكاء الاصطناعي، واللوجات المباشرة
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/60 px-3 py-1.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-emerald-500"
            />
            <span>تحديث تلقائي (10ث)</span>
          </label>
          <button
            type="button"
            onClick={() => {
              fetchStatus(false);
              fetchLogs(selectedLogService);
            }}
            className="flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-sky-400' : ''}`} />
            <span>تحديث الآن</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
          {errorMsg}
        </div>
      )}

      {actionBanner && (
        <div
          className={`flex items-center justify-between gap-2 rounded-lg border px-4 py-3 text-xs ${
            actionBanner.type === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border-red-500/30 bg-red-500/10 text-red-300'
          }`}
        >
          <span>{actionBanner.text}</span>
          <button type="button" onClick={() => setActionBanner(null)} className="text-slate-400 hover:text-white">
            إغلاق
          </button>
        </div>
      )}

      {/* 1. Host Resource Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {/* CPU Load */}
        <div className="rounded-xl border border-slate-800/80 bg-[#0d131f] p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>حمل المعالج (CPU)</span>
            <Cpu className="h-4 w-4 text-sky-400" />
          </div>
          <div className="flex items-baseline justify-between">
            <span className="font-mono text-2xl font-bold text-white">
              {data ? data.host.loadAvg[0] : '—'}
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {data ? `${data.host.cpuCores} vCPU` : ''}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full transition-all ${
                loadPercent > 85 ? 'bg-red-500' : loadPercent > 65 ? 'bg-amber-500' : 'bg-sky-500'
              }`}
              style={{ width: `${loadPercent}%` }}
            />
          </div>
          <p className="font-mono text-[10px] text-slate-400" dir="ltr">
            Load: {data ? data.host.loadAvg.join(' / ') : '—'}
          </p>
        </div>

        {/* Memory */}
        <div className="rounded-xl border border-slate-800/80 bg-[#0d131f] p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>الذاكرة (RAM)</span>
            <MemoryStick className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="flex items-baseline justify-between">
            <span className="font-mono text-2xl font-bold text-white">
              {data ? `${data.host.memory.percent}%` : '—'}
            </span>
            <span className="font-mono text-[11px] text-slate-400" dir="ltr">
              {data ? `${data.host.memory.usedGB} / ${data.host.memory.totalGB} GB` : ''}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full transition-all ${
                (data?.host.memory.percent || 0) > 85 ? 'bg-red-500' : 'bg-emerald-500'
              }`}
              style={{ width: `${data?.host.memory.percent || 0}%` }}
            />
          </div>
          <p className="text-[10px] text-slate-400">
            متاح: <span className="font-mono text-slate-300">{data ? `${data.host.memory.freeGB} GB` : '—'}</span>
          </p>
        </div>

        {/* Disk */}
        <div className="rounded-xl border border-slate-800/80 bg-[#0d131f] p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>مساحة القرص (Disk)</span>
            <HardDrive className="h-4 w-4 text-amber-400" />
          </div>
          <div className="flex items-baseline justify-between">
            <span className="font-mono text-2xl font-bold text-white">
              {data?.host.disk ? `${data.host.disk.percent}%` : '—'}
            </span>
            <span className="font-mono text-[11px] text-slate-400" dir="ltr">
              {data?.host.disk ? `${data.host.disk.usedGB} / ${data.host.disk.totalGB} GB` : ''}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full transition-all ${
                (data?.host.disk?.percent || 0) > 85 ? 'bg-red-500' : 'bg-amber-500'
              }`}
              style={{ width: `${data?.host.disk?.percent || 0}%` }}
            />
          </div>
          <p className="text-[10px] text-slate-400">
            متاح: <span className="font-mono text-slate-300">{data?.host.disk ? `${data.host.disk.availGB} GB` : '—'}</span>
          </p>
        </div>

        {/* Uptime & Core Infra */}
        <div className="rounded-xl border border-slate-800/80 bg-[#0d131f] p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>مدة التشغيل والخدمات</span>
            <Clock className="h-4 w-4 text-purple-400" />
          </div>
          <div className="font-mono text-xl font-bold text-white">
            {data ? formatDuration(data.host.uptimeSeconds) : '—'}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <span
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium border ${
                data?.servicesHealth.goApi.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-red-500/30 bg-red-500/10 text-red-300'
              }`}
            >
              <Database className="h-2.5 w-2.5" />
              API {data?.servicesHealth.goApi.ok ? `${data.servicesHealth.goApi.latencyMs}ms` : 'OFF'}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium border ${
                data?.servicesHealth.redis
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-red-500/30 bg-red-500/10 text-red-300'
              }`}
            >
              Redis {data?.servicesHealth.redis ? 'OK' : 'OFF'}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium border ${
                data?.servicesHealth.mediamtx.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
              }`}
            >
              <Radio className="h-2.5 w-2.5" />
              MediaMTX
            </span>
          </div>
        </div>
      </div>

      {/* 2. PM2 Processes Control Table */}
      <div className="overflow-hidden rounded-xl border border-slate-800/80 bg-[#0d131f]">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-bold text-white">عمليات PM2 والتحكم بالخدمات</h2>
          </div>
          {data?.servicesHealth.trainingActive && (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300">
              <Loader2 className="h-3 w-3 animate-spin" />
              تدريب نشط حالياً ({data.servicesHealth.trainingJobId})
            </span>
          )}
        </div>

        {!data?.pm2.available ? (
          <div className="p-6 text-center text-xs text-slate-400">
            PM2 غير متاح في بيئة التشغيل الحالية (يعمل تلقائياً على سيرفر الإنتاج).
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-800/80 bg-slate-900/50 text-[11px] text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">الخدمة</th>
                  <th className="px-4 py-3 font-medium">الحالة</th>
                  <th className="px-4 py-3 font-medium">PID</th>
                  <th className="px-4 py-3 font-medium">CPU</th>
                  <th className="px-4 py-3 font-medium">RAM</th>
                  <th className="px-4 py-3 font-medium">مدة التشغيل</th>
                  <th className="px-4 py-3 font-medium">إعادات التشغيل</th>
                  <th className="px-4 py-3 font-medium text-left">تحكم</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {data.pm2.processes.map((proc) => {
                  const isOnline = proc.status === 'online';
                  const controllable = CONTROLLABLE_SERVICES.has(proc.name);
                  const canStop = proc.name === 'saqr-ai' || proc.name === 'saqr-mediamtx';

                  return (
                    <tr key={`${proc.id}-${proc.name}`} className="hover:bg-slate-800/25 transition">
                      <td className="px-4 py-3">
                        <div className="font-mono font-bold text-white">{proc.name}</div>
                        <div className="text-[10px] text-slate-400">
                          {SERVICE_LABELS[proc.name] || 'خدمة خلفية'}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {isOnline ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-400">
                            <CheckCircle2 className="h-3 w-3" />
                            online
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[11px] font-semibold text-red-400">
                            <XCircle className="h-3 w-3" />
                            {proc.status}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-300">{proc.pid || '—'}</td>
                      <td className="px-4 py-3 font-mono text-slate-200">{proc.cpu}%</td>
                      <td className="px-4 py-3 font-mono text-slate-200">{proc.memoryMB} MB</td>
                      <td className="px-4 py-3 font-mono text-slate-300">
                        {isOnline ? formatDuration(Math.floor(proc.uptimeMs / 1000)) : 'متوقفة'}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-400">{proc.restarts}</td>
                      <td className="px-4 py-3 text-left">
                        {controllable && (
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={Boolean(busyService)}
                              onClick={() => handlePm2Action(proc.name, 'restart')}
                              className="inline-flex items-center gap-1 rounded border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50 transition"
                            >
                              {busyService === `${proc.name}:restart` ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <RotateCcw className="h-3 w-3" />
                              )}
                              <span>إعادة تشغيل</span>
                            </button>

                            {canStop && (
                              isOnline ? (
                                <button
                                  type="button"
                                  disabled={Boolean(busyService)}
                                  onClick={() => handlePm2Action(proc.name, 'stop')}
                                  className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-50 transition"
                                  title="إيقاف مؤقت"
                                >
                                  <Square className="h-3 w-3" />
                                  <span>إيقاف</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={Boolean(busyService)}
                                  onClick={() => handlePm2Action(proc.name, 'start')}
                                  className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 transition"
                                  title="تشغيل الخدمة"
                                >
                                  <Play className="h-3 w-3" />
                                  <span>تشغيل</span>
                                </button>
                              )
                            )}

                            <button
                              type="button"
                              onClick={() => {
                                setSelectedLogService(proc.name);
                                fetchLogs(proc.name);
                              }}
                              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800/80 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700 hover:text-white transition"
                              title="عرض لوجات الخدمة"
                            >
                              <Terminal className="h-3 w-3" />
                              <span>اللوج</span>
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 3. Live AI Detection & Sweep Health */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-800/80 bg-[#0d131f] p-4 space-y-3">
          <div className="flex items-center gap-2">
            <BrainCircuit className="h-4 w-4 text-emerald-400" />
            <h3 className="text-xs font-bold text-white">حالة الرصد الحي (AI Sweep)</h3>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[10px] text-slate-400">إجمالي الرصد</div>
              <div className="mt-0.5 font-mono text-lg font-bold text-white">
                {data?.detectionStats?.total_detections ?? '—'}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
              <div className="text-[10px] text-slate-400">بانتظار المراجعة</div>
              <div className="mt-0.5 font-mono text-lg font-bold text-amber-400">
                {data?.detectionStats?.unread_detections ?? '—'}
              </div>
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-2.5">
            <div className="text-[10px] text-slate-400 mb-1">آخر دورة فحص (Latest Sweep):</div>
            <div className="font-mono text-[11px] text-emerald-300 break-all" dir="ltr">
              {data?.aiStatus.latestSweep || 'بانتظار إكمال أول دورة فحص...'}
            </div>
          </div>
        </div>

        <div className="lg:col-span-2 rounded-xl border border-slate-800/80 bg-[#0d131f] p-4 space-y-2.5">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-400" />
            <h3 className="text-xs font-bold text-white">آخر المخالفات المسجّلة من محرك الذكاء الاصطناعي</h3>
          </div>
          {!data?.aiStatus.recentAlerts?.length ? (
            <div className="py-6 text-center text-xs text-slate-500">
              لا توجد مخالفات مسجلة في آخر لوجات saqr-ai.
            </div>
          ) : (
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {data.aiStatus.recentAlerts.map((line, idx) => (
                <div
                  key={idx}
                  className="rounded-md border border-slate-800/80 bg-slate-950/70 px-3 py-1.5 font-mono text-[11px] text-slate-200 break-all"
                  dir="ltr"
                >
                  {line}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 4. Live PM2 Log Viewer */}
      <div className="overflow-hidden rounded-xl border border-slate-800/80 bg-[#0d131f]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-3">
          <div className="flex items-center gap-2 flex-wrap">
            <Terminal className="h-4 w-4 text-sky-400" />
            <span className="text-xs font-bold text-white">سجل اللوجات المباشر:</span>
            {(['saqr-ai', 'saqr-api', 'saqr-web', 'saqr-mediamtx'] as const).map((svc) => (
              <button
                key={svc}
                type="button"
                onClick={() => setSelectedLogService(svc)}
                className={`rounded-md px-2.5 py-1 font-mono text-[11px] font-semibold transition border ${
                  selectedLogService === svc
                    ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                    : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-white'
                }`}
              >
                {svc}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setLogTab('out')}
              className={`rounded px-2.5 py-1 text-[11px] font-medium ${
                logTab === 'out' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Output ({outLines.length})
            </button>
            <button
              type="button"
              onClick={() => setLogTab('err')}
              className={`rounded px-2.5 py-1 text-[11px] font-medium ${
                logTab === 'err' ? 'bg-red-500/20 text-red-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              Errors ({errLines.length})
            </button>
            <button
              type="button"
              onClick={() => fetchLogs(selectedLogService)}
              className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:text-white"
              title="تحديث اللوجات"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingLogs ? 'animate-spin text-sky-400' : ''}`} />
            </button>
          </div>
        </div>

        <pre
          dir="ltr"
          className="max-h-80 overflow-auto bg-[#060911] p-4 font-mono text-[11px] leading-relaxed text-slate-300 whitespace-pre-wrap break-all"
        >
          {(logTab === 'out' ? outLines : errLines).length > 0
            ? (logTab === 'out' ? outLines : errLines).join('\n')
            : 'لا توجد سطور مسجلة حالياً.'}
        </pre>
      </div>
    </div>
  );
}

export default function ServerManagementPage() {
  return (
    <PermissionGuard permission="server.manage">
      <ServerManagementContent />
    </PermissionGuard>
  );
}
