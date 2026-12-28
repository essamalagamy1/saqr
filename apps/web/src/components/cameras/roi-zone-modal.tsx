'use client';

import React, { useState, useRef, useEffect } from 'react';
import {
  X,
  RefreshCw,
  Undo2,
  Trash2,
  Square,
  CheckCircle2,
  Loader2,
  Crosshair,
  AlertCircle,
} from 'lucide-react';
import { api } from '@/lib/api';

export interface RoiPoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

interface RoiZoneModalProps {
  camera: {
    id: string;
    name: string;
    branch_name?: string;
    config?: string;
  };
  onClose: () => void;
  onSaved: (cameraId: string, updatedConfig: string) => void;
}

function extractRoiFromConfig(rawConfig?: string): { baseConfig: Record<string, any>; points: RoiPoint[] } {
  let baseConfig: Record<string, any> = {};
  if (rawConfig) {
    try {
      const parsed = typeof rawConfig === 'string' ? JSON.parse(rawConfig) : rawConfig;
      if (parsed && typeof parsed === 'object') {
        baseConfig = parsed;
      }
    } catch {}
  }

  const pts: RoiPoint[] = [];
  if (Array.isArray(baseConfig.roi_polygon)) {
    for (const p of baseConfig.roi_polygon) {
      const x = Number(p?.x);
      const y = Number(p?.y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        pts.push({
          x: Math.max(0, Math.min(1, x)),
          y: Math.max(0, Math.min(1, y)),
        });
      }
    }
  }
  return { baseConfig, points: pts };
}

export function RoiZoneModal({ camera, onClose, onSaved }: RoiZoneModalProps) {
  const initial = extractRoiFromConfig(camera.config);
  const [points, setPoints] = useState<RoiPoint[]>(initial.points);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [frameTick, setFrameTick] = useState<number>(() => Date.now());
  const [frameError, setFrameError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const stageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setFrameError(false);
  }, [frameTick]);

  const getRelativePoint = (clientX: number, clientY: number): RoiPoint | null => {
    const el = stageRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return {
      x: parseFloat(x.toFixed(4)),
      y: parseFloat(y.toFixed(4)),
    };
  };

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (draggingIdx !== null) return;
    // Ignore clicks on vertex handles
    if ((e.target as HTMLElement)?.dataset?.vertexHandle === '1') return;
    const pt = getRelativePoint(e.clientX, e.clientY);
    if (!pt) return;
    setErrorMsg('');
    setPoints((prev) => [...prev, pt]);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingIdx === null) return;
    const pt = getRelativePoint(e.clientX, e.clientY);
    if (!pt) return;
    setPoints((prev) => prev.map((p, idx) => (idx === draggingIdx ? pt : p)));
  };

  const handlePointerUp = () => {
    if (draggingIdx !== null) {
      setDraggingIdx(null);
    }
  };

  const handleQuickRectangle = () => {
    setErrorMsg('');
    setPoints([
      { x: 0.15, y: 0.18 },
      { x: 0.85, y: 0.18 },
      { x: 0.85, y: 0.85 },
      { x: 0.15, y: 0.85 },
    ]);
  };

  const handleUndo = () => {
    setErrorMsg('');
    setPoints((prev) => prev.slice(0, -1));
  };

  const handleClear = () => {
    setErrorMsg('');
    setPoints([]);
  };

  const handleSave = async () => {
    if (saving) return;
    setErrorMsg('');

    if (points.length > 0 && points.length < 3) {
      setErrorMsg('يرجى تحديد 3 نقاط على الأقل لتكوين منطقة مغلقة، أو مسح النقاط للرصد على كامل الصورة.');
      return;
    }

    setSaving(true);
    try {
      const { baseConfig } = extractRoiFromConfig(camera.config);
      const nextConfig: Record<string, any> = {
        ...baseConfig,
        roi_polygon: points.length >= 3 ? points : [],
      };

      const res = await api.patch<{ id: string; config: string }>(`/cameras/${camera.id}/config`, {
        config: nextConfig,
      });

      const updatedConfigStr = res?.config || JSON.stringify(nextConfig);
      onSaved(camera.id, updatedConfigStr);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'تعذر حفظ منطقة الرصد.');
    } finally {
      setSaving(false);
    }
  };

  // Build SVG path in 0..1000 normalized viewBox
  const polySvgPoints = points.map((p) => `${(p.x * 1000).toFixed(1)},${(p.y * 1000).toFixed(1)}`).join(' ');
  const polyPathD =
    points.length >= 3
      ? points
          .map((p, i) => `${i === 0 ? 'M' : 'L'} ${(p.x * 1000).toFixed(1)} ${(p.y * 1000).toFixed(1)}`)
          .join(' ') + ' Z'
      : '';

  const frameUrl = `/api/cameras/${camera.id}/frame?t=${frameTick}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onClick={() => !saving && onClose()}
    >
      <div
        className="flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-800 bg-[#0d131f] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800/80 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
              <Crosshair className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">
                تحديد منطقة الرصد (ROI) — {camera.name}
              </h2>
              <p className="text-[11px] text-slate-400">
                اضغط على الصورة لرسم نقاط منطقة العمل المطلوبة (واسحب أي نقطة لتعديل مكانها). أي حركة خارج المنطقة المضاءة سيتم تجاهلها تماماً.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => !saving && onClose()}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/70 bg-slate-900/50 px-5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleQuickRectangle}
              className="flex items-center gap-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20 transition"
            >
              <Square className="h-3.5 w-3.5" />
              <span>رسم مستطيل سريع</span>
            </button>
            <button
              type="button"
              onClick={handleUndo}
              disabled={points.length === 0}
              className="flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:bg-slate-700 disabled:opacity-40 transition"
            >
              <Undo2 className="h-3.5 w-3.5" />
              <span>تراجع عن نقطة</span>
            </button>
            <button
              type="button"
              onClick={handleClear}
              disabled={points.length === 0}
              className="flex items-center gap-1.5 rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[11px] font-medium text-red-300 hover:bg-red-500/20 disabled:opacity-40 transition"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>مسح (كامل الصورة)</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <span className="rounded bg-slate-800 px-2 py-1 font-mono text-[11px] text-slate-300">
              {points.length >= 3
                ? `منطقة نشطة (${points.length} نقاط)`
                : points.length > 0
                  ? `أضف ${3 - points.length} نقاط لإغلاق المنطقة`
                  : 'كامل الصورة (بدون تقييد)'}
            </span>
            <button
              type="button"
              onClick={() => setFrameTick(Date.now())}
              title="تحديث اللقطة الحية من الكاميرا"
              className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:bg-slate-700 hover:text-white transition"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>تحديث اللقطة</span>
            </button>
          </div>
        </div>

        {/* Interactive Canvas Stage */}
        <div className="flex-1 overflow-y-auto p-4 bg-[#070b12] flex flex-col items-center justify-center">
          <div
            ref={stageRef}
            onClick={handleStageClick}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp}
            className="relative w-full max-w-3xl aspect-video select-none overflow-hidden rounded-lg border border-slate-700 bg-slate-950 cursor-crosshair shadow-inner"
          >
            {!frameError ? (
              <img
                src={frameUrl}
                alt={camera.name}
                draggable={false}
                onError={() => setFrameError(true)}
                className="h-full w-full object-fill pointer-events-none"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs text-slate-400">
                <AlertCircle className="h-6 w-6 text-amber-400" />
                <span>لا توجد لقطة حية متاحة حالياً لهذه الكاميرا.</span>
                <span className="text-[11px] text-slate-500">
                  تأكد أن تطبيق Edge Agent يعمل، أو لا يزال بإمكانك رسم المنطقة بالنسبة المئوية وحفظها.
                </span>
              </div>
            )}

            {/* SVG Mask & Polygon Overlay */}
            <svg
              viewBox="0 0 1000 1000"
              preserveAspectRatio="none"
              className="pointer-events-none absolute inset-0 h-full w-full"
            >
              {/* Darken ignored area outside polygon */}
              {points.length >= 3 && (
                <path
                  d={`M 0 0 H 1000 V 1000 H 0 Z ${polyPathD}`}
                  fill="rgba(0, 0, 0, 0.62)"
                  fillRule="evenodd"
                />
              )}

              {/* Polygon outline */}
              {points.length >= 3 ? (
                <polygon
                  points={polySvgPoints}
                  fill="rgba(16, 185, 129, 0.12)"
                  stroke="#10b981"
                  strokeWidth="4"
                  vectorEffect="non-scaling-stroke"
                />
              ) : points.length >= 2 ? (
                <polyline
                  points={polySvgPoints}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="3"
                  strokeDasharray="8 6"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
            </svg>

            {/* Draggable Vertex Handles */}
            {points.map((p, idx) => (
              <div
                key={idx}
                data-vertex-handle="1"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  setDraggingIdx(idx);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setPoints((prev) => prev.filter((_, i) => i !== idx));
                }}
                title={`نقطة ${idx + 1} — اسحب للتعديل أو كليك يمين للحذف`}
                style={{
                  left: `${p.x * 100}%`,
                  top: `${p.y * 100}%`,
                }}
                className="absolute -translate-x-1/2 -translate-y-1/2 flex h-5 w-5 cursor-grab active:cursor-grabbing items-center justify-center rounded-full border-2 border-white bg-emerald-500 text-[9px] font-bold text-slate-950 shadow-md hover:scale-125 transition-transform"
              >
                {idx + 1}
              </div>
            ))}
          </div>

          {errorMsg && (
            <div className="mt-3 w-full max-w-3xl rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 px-5 py-3 bg-[#0d131f]">
          <p className="text-[11px] text-slate-400">
            تلميح: اضغط <span className="text-slate-200">كليك يمين</span> على أي نقطة لحذفها. تسري المنطقة الجديدة على كل المودلات خلال ثوانٍ تلقائياً.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-md border border-slate-700 px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50 transition"
            >
              إلغاء
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60 transition"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              <span>{saving ? 'جاري الحفظ...' : 'حفظ منطقة الرصد'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
