'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  Camera,
  BrainCircuit,
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ArrowUpRight,
  ShieldAlert,
  RefreshCw,
  Printer,
  ChevronLeft,
  Video,
  Download,
  Loader2,
  Calendar,
  X
} from 'lucide-react';
import { api, getValidToken, redirectToLogin } from '@/lib/api';
import { LiveStreamPlayer } from '@/components/dashboard/live-stream-player';
import { PermissionGuard } from '@/components/auth/permission-guard';
import { usePermissions } from '@/components/auth/permission-context';

function DashboardContent() {
  const { can } = usePermissions();
  const [stats, setStats] = useState({
    active_cameras: 0,
    active_services: 3,
    total_detections: 0,
    unread_detections: 0,
  });

  const [liveCameras, setLiveCameras] = useState<any[]>([]);
  const [recentDetections, setRecentDetections] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportFromDate, setExportFromDate] = useState<string>('');
  const [exportToDate, setExportToDate] = useState<string>('');
  const [exportFeedback, setExportFeedback] = useState<'all' | 'verified_positive' | 'false_positive'>('all');
  const [exportAnnotated, setExportAnnotated] = useState<boolean>(true);
  const [exportError, setExportError] = useState<string>('');

  const applyExportPreset = (days: number | 'all') => {
    setExportError('');
    if (days === 'all') {
      setExportFromDate('');
      setExportToDate('');
      return;
    }
    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - (days - 1));
    const fmt = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    setExportFromDate(fmt(start));
    setExportToDate(fmt(end));
  };

  const handleDownloadAllImagesZip = async () => {
    if (downloadingZip) return;
    setExportError('');
    if (exportFromDate && exportToDate && exportFromDate > exportToDate) {
      setExportError('تاريخ البداية لا يمكن أن يكون بعد تاريخ النهاية.');
      return;
    }
    setDownloadingZip(true);
    try {
      const token = await getValidToken();
      if (!token) {
        redirectToLogin();
        return;
      }

      const params = new URLSearchParams();
      if (exportFromDate) params.set('from', exportFromDate);
      if (exportToDate) params.set('to', exportToDate);
      if (exportFeedback !== 'all') params.set('feedback', exportFeedback);
      params.set('annotated', exportAnnotated ? '1' : '0');
      const qs = params.toString();

      const res = await fetch(`/api/detections/export-zip${qs ? `?${qs}` : ''}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (res.status === 401) {
        redirectToLogin();
        return;
      }

      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error || 'تعذر تنزيل صور الرصد.');
      }

      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition') || '';
      const match = disposition.match(/filename="?([^";]+)"?/i);
      const rangeSuffix =
        exportFromDate && exportToDate
          ? `${exportFromDate}_to_${exportToDate}`
          : exportFromDate
            ? `from_${exportFromDate}`
            : exportToDate
              ? `to_${exportToDate}`
              : 'all';
      const fileName = match?.[1] || `detections_images_${rangeSuffix}.zip`;

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setShowExportModal(false);
    } catch (err: any) {
      setExportError(err?.message || 'حدث خطأ أثناء تجهيز الملف المضغوط.');
    } finally {
      setDownloadingZip(false);
    }
  };

  const fetchLiveStats = async () => {
    try {
      const [statsData, detData, camsData] = await Promise.all([
        api.get<any>('/detections/stats').catch(() => null),
        api.get<any[]>('/detections/?limit=6').catch(() => []),
        api.get<any[]>('/cameras/').catch(() => []),
      ]);

      const cams = Array.isArray(camsData) ? camsData : [];
      const activeCams = cams.filter((c: any) => c.status === 'active' || c.status === 'online');
      const activeCount = activeCams.length;

      const validDetections = Array.isArray(detData) ? detData : [];

      setStats({
        active_cameras: activeCount,
        active_services: 3, // strictly 3 YOLO26 models
        total_detections: statsData?.total_detections ?? validDetections.length,
        unread_detections: statsData?.unread_detections ?? 0,
      });

      setRecentDetections(validDetections.slice(0, 6));
      setLiveCameras(cams);
    } catch (e) {
      console.error('Error fetching live stats:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchLiveStats();
    const interval = setInterval(fetchLiveStats, 8000);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="space-y-6">
      {/* 1. Operational Command Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-white">
              مركز العمليات والمراقبة الميدانية
            </h1>
            <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 text-[11px] font-medium text-emerald-400 font-mono">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
              ONLINE
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            تحليل بث الكاميرات المباشر بنماذج YOLO26 المستقلة (الكمامة، القفازات، الهاتف)
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={fetchLiveStats}
            title="تحديث البيانات لحظياً"
            className="flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition"
          >
            <RefreshCw className="h-3.5 w-3.5 text-slate-400" />
            <span>تحديث</span>
          </button>
          {can('detections.export_zip') && (
            <button
              onClick={() => {
                setExportError('');
                setShowExportModal(true);
              }}
              disabled={downloadingZip}
              title="تنزيل صور الرصد في ملف ZIP مقسم حسب المودل"
              className="flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:text-white hover:bg-emerald-600/80 disabled:opacity-60 disabled:cursor-not-allowed transition"
            >
              {downloadingZip ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>{downloadingZip ? 'جاري التجهيز...' : 'تنزيل صور الرصد (ZIP)'}</span>
            </button>
          )}
          <button
            onClick={() => window.print()}
            title="طباعة تقرير العمليات"
            className="flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition"
          >
            <Printer className="h-3.5 w-3.5 text-slate-400" />
            <span>تقرير</span>
          </button>
          {can('live.view') && (
            <Link
              href="/live"
              className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition"
            >
              <Video className="h-3.5 w-3.5" />
              <span>شاشة البث الكاملة</span>
            </Link>
          )}
        </div>
      </div>

      {/* 2. Key Operational Metrics Cards */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        {/* Active Cameras */}
        <Link 
          href="/cameras" 
          className="rounded-lg border border-slate-800/80 bg-[#0d131f] p-4 hover:border-slate-700 transition block group"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="font-medium">الكاميرات المتصلة</span>
            <Camera className="h-4 w-4 text-slate-400 group-hover:text-sky-400 transition-colors" />
          </div>
          <div className="mt-2.5 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-white tracking-tight">
              {stats.active_cameras}
            </span>
            <span className="text-xs text-slate-400">كاميرات نشطة</span>
          </div>
          <div className="mt-2 text-[11px] text-slate-400 flex items-center gap-1.5">
            {stats.active_cameras > 0 ? (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                <span className="text-emerald-400/90 font-medium">بث RTSP قيد التحليل الميداني</span>
              </>
            ) : (
              <span className="text-slate-400">لا توجد كاميرات متصلة حالياً</span>
            )}
          </div>
        </Link>

        {/* AI Models Metric */}
        <Link 
          href="/ai-services" 
          className="rounded-lg border border-slate-800/80 bg-[#0d131f] p-4 hover:border-slate-700 transition block group"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="font-medium">نماذج YOLO26</span>
            <BrainCircuit className="h-4 w-4 text-slate-400 group-hover:text-sky-400 transition-colors" />
          </div>
          <div className="mt-2.5 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-white tracking-tight">
              3
            </span>
            <span className="text-xs text-slate-400">موديلات مستقلة</span>
          </div>
          <div className="mt-2 text-[11px] text-slate-400">
            الكمامة • القفازات والأيدي • الهاتف المحمول
          </div>
        </Link>

        {/* Total Today Detections */}
        <Link 
          href="/detections" 
          className="rounded-lg border border-slate-800/80 bg-[#0d131f] p-4 hover:border-slate-700 transition block group"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="font-medium">إجمالي أحداث اليوم</span>
            <Activity className="h-4 w-4 text-slate-400 group-hover:text-sky-400 transition-colors" />
          </div>
          <div className="mt-2.5 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-white tracking-tight">
              {stats.total_detections}
            </span>
            <span className="text-xs text-slate-400">حدث مرصود</span>
          </div>
          <div className="mt-2 text-[11px] text-slate-400">
            محدث لحظياً مع كل إطار معالج
          </div>
        </Link>

        {/* Unread / Pending Action */}
        <Link 
          href="/detections?status=unreviewed" 
          className="rounded-lg border border-slate-800/80 bg-[#0d131f] p-4 hover:border-red-500/40 transition block group"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="font-medium">المخالفات المعلقة</span>
            <ShieldAlert className="h-4 w-4 text-slate-400 group-hover:text-red-400 transition-colors" />
          </div>
          <div className="mt-2.5 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-red-400 tracking-tight">
              {stats.unread_detections}
            </span>
            <span className="text-xs text-slate-400">تتطلب المراجعة</span>
          </div>
          <div className="mt-2 text-[11px] text-slate-400">
            تنبيهات سلامة تتطلب اعتماداً ميدانياً
          </div>
        </Link>
      </div>

      {/* 3. Live Feeds Operational Preview */}
      <div className="rounded-lg border border-slate-800/80 bg-[#0d131f] p-4 sm:p-5">
        <div className="flex items-center justify-between mb-3.5">
          <div className="flex items-center gap-2">
            <span className={`h-2 w-2 rounded-full ${liveCameras.length > 0 ? 'bg-emerald-500' : 'bg-slate-600'}`} />
            <h2 className="text-xs sm:text-sm font-bold text-white">معاينة البث المباشر للكاميرات</h2>
            <span className="font-mono text-[11px] text-slate-400">
              ({liveCameras.length} قنوات)
            </span>
          </div>
          <Link 
            href="/live" 
            className="text-xs font-medium text-sky-400 hover:text-sky-300 flex items-center gap-1 transition"
          >
            <span>شاشة المراقبة المجمعة</span>
            <ChevronLeft className="h-3.5 w-3.5" />
          </Link>
        </div>

        {liveCameras.length === 0 ? (
          <div className="rounded-md border border-dashed border-slate-800 p-8 text-center">
            <Camera className="h-8 w-8 mx-auto mb-2 text-slate-600" />
            <p className="text-xs font-semibold text-slate-300">لا توجد قنوات بث مضافة حالياً</p>
            <p className="text-[11px] text-slate-400 mt-1 mb-3">يمكنك سحب قنوات مسجل DVR أو إضافة كاميرات RTSP من صفحة إدارة الكاميرات</p>
            <Link
              href="/cameras"
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition"
            >
              <span>إدارة وربط الكاميرات</span>
              <ChevronLeft className="h-3.5 w-3.5" />
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {liveCameras.slice(0, 4).map((cam) => {
              const ip = cam.dvr_ip || '';
              const ch = cam.dvr_channel || 'CH1';
              return (
                <Link
                  key={cam.id}
                  href="/live"
                  className="group overflow-hidden rounded-md border border-slate-800 bg-[#070b14] flex flex-col justify-between hover:border-slate-700 transition"
                >
                  <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800/80 bg-slate-900/60 text-xs">
                    <span className="font-semibold text-slate-200 truncate">{cam.name}</span>
                    <span className="font-mono text-[10px] text-slate-400 px-1.5 py-0.5 rounded bg-slate-800">
                      {ch}
                    </span>
                  </div>
                  <div className="relative aspect-video w-full flex items-center justify-center overflow-hidden bg-black">
                    <LiveStreamPlayer
                      cameraId={cam.id}
                      cameraName={cam.name}
                      ip={ip}
                      channel={ch}
                      objectFit="cover"
                      className="w-full h-full select-none"
                      intervalMs={2000}
                    />
                    <div className="absolute top-2 right-2 text-[9px] font-mono text-emerald-400 bg-black/80 px-1.5 py-0.5 rounded border border-emerald-500/20 flex items-center gap-1 shadow pointer-events-none">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      LIVE
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. Real-time Incident Feed Table */}
      <div className="rounded-lg border border-slate-800/80 bg-[#0d131f] p-4 sm:p-5">
        <div className="flex items-center justify-between mb-3.5">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-sky-400" />
            <h2 className="text-xs sm:text-sm font-bold text-white">سجل العمليات والإنذارات الحية</h2>
            <span className="font-mono text-[10px] rounded bg-slate-800 px-1.5 py-0.5 text-slate-400">
              {recentDetections.length} أحداث
            </span>
          </div>
          <Link 
            href="/detections" 
            className="text-xs font-medium text-sky-400 hover:text-sky-300 flex items-center gap-1 transition"
          >
            <span>عرض السجل كاملاً</span>
            <ChevronLeft className="h-3.5 w-3.5" />
          </Link>
        </div>

        {recentDetections.length === 0 ? (
          <div className="rounded-md border border-dashed border-slate-800 p-8 text-center text-slate-400">
            <CheckCircle2 className="h-6 w-6 mx-auto mb-2 text-emerald-500/60" />
            <p className="text-xs font-semibold text-slate-300">لا توجد مخالفات مسجلة حالياً</p>
            <p className="text-[11px] text-slate-400 mt-0.5">كاميرات المراقبة تعمل ونظام التحليل في وضع الجاهزية</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400 font-medium">
                  <th className="pb-2.5 pr-3">التوقيت</th>
                  <th className="pb-2.5">الكاميرا</th>
                  <th className="pb-2.5">المخالفة / الحدث</th>
                  <th className="pb-2.5">نسبة الثقة</th>
                  <th className="pb-2.5">مستوى الخطورة</th>
                  <th className="pb-2.5 pl-3 text-left">المعاينة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {recentDetections.map((det) => (
                  <tr key={det.id} className="hover:bg-slate-800/30 transition">
                    <td className="py-2.5 pr-3 font-mono text-slate-400 text-[11px]" dir="ltr">
                      {det.detected_at
                        ? new Date(det.detected_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
                        : 'الآن'}
                    </td>
                    <td className="py-2.5 font-medium text-slate-200">
                      {det.camera_name || 'كاميرا غير محددة'}
                    </td>
                    <td className="py-2.5 text-slate-100 font-semibold">
                      {det.type}
                    </td>
                    <td className="py-2.5 font-mono text-emerald-400">
                      {Math.round((det.confidence || 0.90) * 100)}%
                    </td>
                    <td className="py-2.5">
                      <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold border ${
                        det.severity === 'high'
                          ? 'border-red-500/20 bg-red-500/10 text-red-400'
                          : 'border-amber-500/20 bg-amber-500/10 text-amber-400'
                      }`}>
                        {det.severity === 'high' ? 'عالية' : 'متوسطة'}
                      </span>
                    </td>
                    <td className="py-2.5 pl-3 text-left">
                      <Link
                        href={`/detections?highlight=${det.id}`}
                        className="rounded border border-slate-700 bg-slate-800/60 px-2 py-1 text-[11px] font-medium text-slate-300 hover:text-white hover:bg-slate-700 transition"
                      >
                        معاينة
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Export Detection Images Modal */}
      {showExportModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => !downloadingZip && setShowExportModal(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-800 bg-[#0d131f] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400">
                  <Calendar className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-white">تنزيل صور الرصد (ZIP)</h2>
                  <p className="text-[11px] text-slate-400">مقسمة تلقائياً في مجلدات حسب كل مودل</p>
                </div>
              </div>
              <button
                onClick={() => !downloadingZip && setShowExportModal(false)}
                disabled={downloadingZip}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white transition"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {/* Quick Presets */}
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">اختيار سريع للفترة</label>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: 'اليوم', value: 1 as const },
                    { label: 'آخر 3 أيام', value: 3 as const },
                    { label: 'آخر 7 أيام', value: 7 as const },
                    { label: 'آخر 30 يوم', value: 30 as const },
                    { label: 'الكل', value: 'all' as const },
                  ].map((preset) => (
                    <button
                      key={String(preset.value)}
                      type="button"
                      onClick={() => applyExportPreset(preset.value)}
                      className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300 transition"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Date Inputs */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">من تاريخ</label>
                  <input
                    type="date"
                    value={exportFromDate}
                    onChange={(e) => {
                      setExportError('');
                      setExportFromDate(e.target.value);
                    }}
                    className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">إلى تاريخ</label>
                  <input
                    type="date"
                    value={exportToDate}
                    onChange={(e) => {
                      setExportError('');
                      setExportToDate(e.target.value);
                    }}
                    className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Optional Status Filter */}
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">نوع الحالات</label>
                <select
                  value={exportFeedback}
                  onChange={(e) => setExportFeedback(e.target.value as 'all' | 'verified_positive' | 'false_positive')}
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                >
                  <option value="all">جميع صور الرصد</option>
                  <option value="verified_positive">الرصد المؤكد فقط</option>
                  <option value="false_positive">الإنذارات الخاطئة فقط</option>
                </select>
              </div>

              {/* Draw bounding boxes toggle */}
              <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-200 hover:border-emerald-500/40 transition">
                <input
                  type="checkbox"
                  checked={exportAnnotated}
                  onChange={(e) => setExportAnnotated(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-emerald-500"
                />
                <span>رسم مربع التحديد والتسمية على الصور (ما رصده المودل)</span>
              </label>

              {exportError && (
                <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {exportError}
                </div>
              )}

              <p className="text-[11px] text-slate-400">
                اترك التاريخ فارغاً لتنزيل <span className="text-slate-200 font-medium">جميع</span> الصور، مقسمة داخل مجلدات: <span className="font-mono text-slate-300">face_mask / gloves / phone</span> وبداخل كل منها: <span className="font-mono text-slate-300">confirmed / false_positive / unreviewed</span>.
              </p>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2 border-t border-slate-800/80 pt-3">
              <button
                type="button"
                onClick={() => setShowExportModal(false)}
                disabled={downloadingZip}
                className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50 transition"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleDownloadAllImagesZip}
                disabled={downloadingZip}
                className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60 disabled:cursor-not-allowed transition"
              >
                {downloadingZip ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span>{downloadingZip ? 'جاري تجهيز الملف...' : 'بدء التنزيل'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function DashboardPage() {
  return (
    <PermissionGuard permission="dashboard.view">
      <DashboardContent />
    </PermissionGuard>
  );
}
