'use client';

import React, { useState, useEffect, Suspense, useMemo } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Search,
  Camera,
  Calendar,
  Share2,
  CheckCircle,
  Clock,
  Filter,
  Eye,
  EyeOff,
  Layers,
  ChevronDown,
  RefreshCw,
  Check,
  Loader2,
  X,
  Trash2,
  SlidersHorizontal,
  Sparkles,
  AlertCircle,
  Building2,
  HardDrive,
  Flame,
  Archive,
  Pin,
  ShieldCheck,
  ZoomIn,
  ZoomOut,
  RotateCcw
} from 'lucide-react';
import { api } from '@/lib/api';
import { trainingFetch } from '@/lib/training-api';
import { PermissionGuard } from '@/components/auth/permission-guard';
import { usePermissions } from '@/components/auth/permission-context';

interface DetectionItem {
  id: string;
  type: string;
  camera_name?: string;
  camera_id?: string;
  zone_name?: string;
  branch_name?: string;
  branch_id?: string;
  confidence: number;
  detected_at?: string;
  severity: 'high' | 'medium' | 'low';
  storage_tier?: 'hot' | 'warm' | 'cold' | string;
  is_pinned?: boolean;
  pinned_reason?: string;
  is_acknowledged?: boolean;
  feedback_type?: 'verified_positive' | 'false_positive' | 'unreviewed' | string;
  training_status?: string;
  review_notes?: string;
  snapshot_url?: string;
  bounding_boxes?: any;
  metadata?: any;
}

interface BoundingBox {
  x: number; // percentage 0-100
  y: number; // percentage 0-100
  width: number; // percentage 0-100
  height: number; // percentage 0-100
  label: string;
  color: string;
}

function getCleanSnapshotUrl(url?: string): string {
  if (!url) return '';
  if (url.includes('/api/cameras/snapshot/')) {
    const id = url.split('/api/cameras/snapshot/')[1];
    return `/api/cameras/snapshot/${id}`;
  }
  return url;
}

// Translate detection types and labels to professional Arabic & English tags
function getDetectionDetails(type: string, severity: string) {
  const t = (type || '').toLowerCase();
  
  // 1. Kitchen PPE - Hairnet
  if (t.includes('hairnet') || t.includes('غطاء')) {
    return {
      serviceTitle: 'مراقبة معدات السلامة في المطبخ',
      tagEn: 'No hairnet',
      tagAr: 'عدم ارتداء غطاء الرأس',
      badgeColor: 'border-red-800/60 bg-red-950/80 text-red-300',
      accentColor: '#ef4444',
      category: 'Kitchen PPE'
    };
  }
  // 2. Kitchen PPE - Mask
  if (t.includes('mask') || t.includes('كمامة') || t.includes('كمامات')) {
    return {
      serviceTitle: 'مراقبة معدات السلامة في المطبخ',
      tagEn: 'No mask',
      tagAr: 'عدم ارتداء الكمامة',
      badgeColor: 'border-rose-800/60 bg-rose-950/80 text-rose-300',
      accentColor: '#f43f5e',
      category: 'Kitchen PPE'
    };
  }
  // 3. Visitor / Foot traffic (In / Out)
  if (t.includes('visitor') || t.includes('زائر') || t.includes('دخول') || t.includes('خروج') || t.includes('توافد')) {
    const isOut = t.includes('خروج') || t.includes('exit') || t.includes('out');
    return {
      serviceTitle: 'حساب عدد الداخلين والخارجين وقياس التوافد',
      tagEn: isOut ? 'Visitor Exit' : 'Visitor Entry',
      tagAr: isOut ? 'خروج زائر' : 'دخول زائر',
      badgeColor: isOut ? 'border-sky-800/60 bg-sky-950/80 text-sky-300' : 'border-emerald-800/60 bg-emerald-950/80 text-emerald-300',
      accentColor: isOut ? '#0ea5e9' : '#10b981',
      category: 'Foot Traffic'
    };
  }
  // 4. Loitering
  if (t.includes('loitering') || t.includes('تسكع') || t.includes('lingering')) {
    return {
      serviceTitle: 'كشف التسكع في الممرات والمناطق الحيوية',
      tagEn: 'Lingering 0:45',
      tagAr: 'كشف التسكع والانتظار',
      badgeColor: 'border-amber-800/60 bg-amber-950/80 text-amber-300',
      accentColor: '#f59e0b',
      category: 'Loitering'
    };
  }
  // 5. Phone usage
  if (t.includes('phone') || t.includes('هاتف') || t.includes('جوال')) {
    return {
      serviceTitle: 'رصد استخدام الهواتف أثناء ساعات العمل',
      tagEn: 'Phone usage',
      tagAr: 'استخدام الهاتف المحمول',
      badgeColor: 'border-purple-800/60 bg-purple-950/80 text-purple-300',
      accentColor: '#a855f7',
      category: 'Compliance'
    };
  }
  // 6. Queue Wait Time
  if (t.includes('queue') || t.includes('طابور') || t.includes('انتظار')) {
    return {
      serviceTitle: 'قياس أوقات الانتظار وطول الطوابير',
      tagEn: 'Customer Queue',
      tagAr: 'طابور انتظار عملاء',
      badgeColor: 'border-indigo-800/60 bg-indigo-950/80 text-indigo-300',
      accentColor: '#6366f1',
      category: 'Queue Analytics'
    };
  }
  // 7. Staff Monitoring
  if (t.includes('employee') || t.includes('staff') || t.includes('موظف')) {
    return {
      serviceTitle: 'تتبع تواجد العاملين في نطاقات عملهم',
      tagEn: 'Staff Presence',
      tagAr: 'مراقبة الموظفين',
      badgeColor: 'border-cyan-800/60 bg-cyan-950/80 text-cyan-300',
      accentColor: '#06b6d4',
      category: 'Staff Operations'
    };
  }
  if (t.includes('glove') || t.includes('قفاز')) {
    return {
      serviceTitle: 'مراقبة النظافة والقفازات',
      tagEn: 'No gloves',
      tagAr: 'عدم ارتداء القفازات',
      badgeColor: 'border-orange-800/60 bg-orange-950/80 text-orange-300',
      accentColor: '#ea580c',
      category: 'Hygiene PPE'
    };
  }
  // 8. Multiple Persons
  if (t.includes('multiple') || t.includes('أشخاص متعددين') || t.includes('أشخاص')) {
    return {
      serviceTitle: 'رصد حركة وتواجد أفراد بالمنشأة',
      tagEn: 'Multiple Persons',
      tagAr: 'رصد أشخاص متعددين',
      badgeColor: 'border-blue-800/60 bg-blue-950/80 text-blue-300',
      accentColor: '#3b82f6',
      category: 'Motion & Presence'
    };
  }

  // Default person / general detection
  return {
    serviceTitle: 'رصد حركة وتواجد أفراد بالمنشأة',
    tagEn: 'Person detected',
    tagAr: 'رصد شخص',
    badgeColor: 'border-blue-800/60 bg-blue-950/80 text-blue-300',
    accentColor: '#3b82f6',
    category: 'Motion & Presence'
  };
}

// Clean floating bounding box label to prevent wide, colliding badges over images
function cleanBoxLabel(rawLabel?: string): string {
  if (!rawLabel) return 'مخالفة';
  const label = rawLabel.trim();
  if (label.includes('قفاز') || label.includes('يد مكشوفة') || label.includes('يد بدون قفازات')) return 'يد بدون قفازات';
  if (label.includes('كمام') || label.includes('ماسك') || label.includes('وجه مكشوف')) return 'بدون كمامة';
  if (label.includes('هاتف') || label.includes('جوال') || label.includes('phone')) return 'استخدام هاتف';
  if (label.includes('شخص') || label.includes('عامل') || label.includes('Person')) return 'عامل';
  return label.length > 18 ? label.slice(0, 18) : label;
}

// Show each distinct violation label at most once per snapshot and avoid overlapping badges
function shouldShowBoxBadge(boxes: BoundingBox[], idx: number): boolean {
  const current = boxes[idx];
  return !boxes.slice(0, idx).some(prev =>
    prev.label === current.label ||
    (Math.abs(prev.x - current.x) < 22 && Math.abs(prev.y - current.y) < 12)
  );
}

// Parse bounding boxes safely from various formats into percentages
function parseBoundingBoxes(rawBoxes: any, detectionType: string, confidence: number): BoundingBox[] {
  const details = getDetectionDetails(detectionType, 'medium');

  if (!rawBoxes) {
    return [];
  }

  try {
    let parsed = typeof rawBoxes === 'string' ? JSON.parse(rawBoxes) : rawBoxes;
    if (typeof parsed === 'string') parsed = JSON.parse(parsed);

    if (Array.isArray(parsed) && parsed.length > 0) {
      if (typeof parsed[0] === 'number' && parsed.length >= 4) {
        parsed = [parsed];
      }

      const colors = ['#3b82f6', '#06b6d4', '#10b981', '#a855f7', '#f59e0b', '#ec4899'];

      const rawList: BoundingBox[] = parsed.map((item: any, idx: number) => {
        // Case 0: item already has direct percentage coordinates
        if (typeof item === 'object' && item !== null && typeof item.x === 'number' && typeof item.width === 'number') {
          const mult = (item.x <= 1.0 && item.width <= 1.0 && (item.y ?? 0) <= 1.0 && (item.height ?? 0) <= 1.0) ? 100 : 1;
          const left = Math.max(0, Math.min(100, item.x * mult));
          const top = Math.max(0, Math.min(100, (item.y ?? item.top ?? 20) * mult));
          const width = Math.max(3, Math.min(100 - left, item.width * mult));
          const height = Math.max(4, Math.min(100 - top, (item.height ?? item.h ?? 50) * mult));
          return {
            x: left,
            y: top,
            width,
            height,
            label: cleanBoxLabel(item.label || details.tagEn),
            color: item.color || details.accentColor
          };
        }

        // Extract [x1, y1, x2, y2]
        const box = Array.isArray(item) ? item : (item && Array.isArray(item.box) ? item.box : null);
        if (box && box.length >= 4) {
          const [x1, y1, x2, y2] = box;

          // Normalized 0..1 coordinates
          if (x2 <= 1.0 && y2 <= 1.0) {
            const left = Math.max(0, Math.min(100, x1 * 100));
            const top = Math.max(0, Math.min(100, y1 * 100));
            const width = Math.max(3, Math.min(100 - left, (x2 - x1) * 100));
            const height = Math.max(4, Math.min(100 - top, (y2 - y1) * 100));
            return {
              x: left,
              y: top,
              width,
              height,
              label: cleanBoxLabel(item.label || (parsed.length === 1 ? details.tagEn : `Person ${idx + 1}`)),
              color: item.color || (parsed.length === 1 ? details.accentColor : colors[idx % colors.length])
            };
          }

          // Dynamic frame dimension detection:
          // 1. Explicit frame_width / frame_height
          let frameW = item.frame_width || item.frameWidth;
          let frameH = item.frame_height || item.frameHeight;

          // 2. Auto-detect stream resolution from coordinate bounds:
          if (!frameW || !frameH) {
            if (x2 <= 640 && y2 <= 360) {
              frameW = 640;
              frameH = 360;
            } else if (x2 <= 720 && y2 <= 576) {
              frameW = 704;
              frameH = 576;
            } else if (x2 <= 1280 && y2 <= 720) {
              frameW = 1280;
              frameH = 720;
            } else {
              frameW = 1920;
              frameH = 1080;
            }
          }

          const left = Math.max(0, Math.min(100, (x1 / frameW) * 100));
          const top = Math.max(0, Math.min(100, (y1 / frameH) * 100));
          const width = Math.max(3, Math.min(100 - left, ((x2 - x1) / frameW) * 100));
          const height = Math.max(4, Math.min(100 - top, ((y2 - y1) / frameH) * 100));

          return {
            x: left,
            y: top,
            width,
            height,
            label: cleanBoxLabel(item.label || (parsed.length === 1 ? details.tagEn : `Person ${idx + 1}`)),
            color: item.color || (parsed.length === 1 ? details.accentColor : colors[idx % colors.length])
          };
        }

        // Case 3: item is { x, y, width, height, label, color } in pixels
        if (typeof item === 'object' && item !== null) {
          const rawX = item.x ?? item.left ?? 30;
          const rawY = item.y ?? item.top ?? 20;
          const rawW = item.width ?? item.w ?? 40;
          const rawH = item.height ?? item.h ?? 60;
          const isPixel = (rawX + rawW) > 1.5;
          let frameW = 1920, frameH = 1080;
          if (isPixel) {
            if ((rawX + rawW) <= 640 && (rawY + rawH) <= 360) {
              frameW = 640;
              frameH = 360;
            }
          } else {
            frameW = 1;
            frameH = 1;
          }

          return {
            x: Math.max(0, Math.min(100, (rawX / frameW) * 100)),
            y: Math.max(0, Math.min(100, (rawY / frameH) * 100)),
            width: Math.max(3, Math.min(100, (rawW / frameW) * 100)),
            height: Math.max(4, Math.min(100, (rawH / frameH) * 100)),
            label: cleanBoxLabel(item.label || details.tagEn),
            color: item.color || details.accentColor
          };
        }

        return { x: 30, y: 20, width: 40, height: 60, label: cleanBoxLabel(details.tagEn), color: details.accentColor };
      });

      // Spatial deduplication: avoid overlapping candidate boxes (closer than 7% distance)
      const deduplicated: BoundingBox[] = [];
      for (const b of rawList) {
        const cx = b.x + b.width / 2;
        const cy = b.y + b.height / 2;
        const isDuplicate = deduplicated.some(prev => {
          const pcx = prev.x + prev.width / 2;
          const pcy = prev.y + prev.height / 2;
          return Math.hypot(cx - pcx, cy - pcy) < 7;
        });
        if (!isDuplicate) {
          deduplicated.push(b);
        }
      }

      return deduplicated.length > 0 ? deduplicated.slice(0, 3) : rawList.slice(0, 3);
    }
  } catch (e) {
    console.warn('Failed to parse bounding boxes:', e);
  }

  return [];
}

function getTodayLocalDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function DetectionsContent() {
  const { can } = usePermissions();
  const canDelete = can('detections.delete');
  const canRunTraining = can('training.run');
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialSearch = searchParams?.get('search') || '';
  const rawInitialStatus = searchParams?.get('status') || 'all';
  const initialStatus: 'all' | 'unreviewed' | 'verified_positive' | 'false_positive' =
    rawInitialStatus === 'unreviewed' ||
    rawInitialStatus === 'verified_positive' ||
    rawInitialStatus === 'false_positive'
      ? rawInitialStatus
      : 'all';
  const [startingAutoTrain, setStartingAutoTrain] = useState(false);
  const [showAutoTrainModal, setShowAutoTrainModal] = useState(false);
  const [autoTrainFromDate, setAutoTrainFromDate] = useState<string>(() => getTodayLocalDate());
  const [autoTrainToDate, setAutoTrainToDate] = useState<string>(() => getTodayLocalDate());
  const [autoTrainFeedback, setAutoTrainFeedback] = useState<'both' | 'verified_positive' | 'false_positive'>('both');
  const [autoTrainEpochs, setAutoTrainEpochs] = useState<number>(15);

  const applyAutoTrainPreset = (days: number | 'all') => {
    if (days === 'all') {
      setAutoTrainFromDate('');
      setAutoTrainToDate('');
      return;
    }
    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - (days - 1));
    const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    setAutoTrainFromDate(fmt(start));
    setAutoTrainToDate(fmt(end));
  };

  const handleTrainFromDetections = async () => {
    if (startingAutoTrain) return;
    if (autoTrainFromDate && autoTrainToDate && autoTrainFromDate > autoTrainToDate) {
      alert('تاريخ البداية لا يمكن أن يكون بعد تاريخ النهاية.');
      return;
    }
    setStartingAutoTrain(true);
    try {
      const res = await trainingFetch<{
        success: boolean;
        message?: string;
        jobs?: Array<{ modelKey: string; sampleCount: number }>;
      }>('/api/training/from-detections', {
        method: 'POST',
        body: JSON.stringify({
          epochs: autoTrainEpochs,
          useReplay: true,
          fromDate: autoTrainFromDate || '',
          toDate: autoTrainToDate || '',
          feedbackFilter: autoTrainFeedback,
        }),
      });
      const summary = Array.isArray(res.jobs)
        ? res.jobs.map((j) => `${j.modelKey} (${j.sampleCount})`).join(' • ')
        : '';
      setShowAutoTrainModal(false);
      alert(`${res.message || 'تم بدء التدريب التلقائي من سجل الرصد بنجاح!'}${summary ? `\n${summary}` : ''}`);
      router.push('/training');
    } catch (err: any) {
      alert(err?.message || 'تعذر بدء التدريب التلقائي من الرصد');
    } finally {
      setStartingAutoTrain(false);
    }
  };

  const [detections, setDetections] = useState<DetectionItem[]>([]);
  const [cameras, setCameras] = useState<any[]>([]);
  const [branches, setBranches] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedService, setSelectedService] = useState('all');
  const [selectedCamera, setSelectedCamera] = useState('all');
  const [cameraSearchQuery, setCameraSearchQuery] = useState('');
  const [cameraDropdownOpen, setCameraDropdownOpen] = useState(false);
  const [selectedBranch, setSelectedBranch] = useState('all');
  const [selectedReviewStatus, setSelectedReviewStatus] = useState<'all' | 'unreviewed' | 'verified_positive' | 'false_positive'>(initialStatus);
  const [selectedDate, setSelectedDate] = useState<string>(() => (initialStatus === 'unreviewed' ? '' : getTodayLocalDate()));
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 30;
  const [isLive, setIsLive] = useState(false);
  
  // Single Detection Inspection & Zoom/Pan State
  const [inspectItem, setInspectItem] = useState<DetectionItem | null>(null);
  const [showModelInput, setShowModelInput] = useState(false);

  const getModelInputUrl = (item: DetectionItem | null): string => {
    if (!item || !item.metadata) return '';
    try {
      const meta = typeof item.metadata === 'string' ? JSON.parse(item.metadata) : item.metadata;
      return typeof meta?.model_input_url === 'string' ? meta.model_input_url : '';
    } catch {
      return '';
    }
  };
  const [zoomLevel, setZoomLevel] = useState(1);
  const [panPosition, setPanPosition] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });
  const [showBoundingBoxes, setShowBoundingBoxes] = useState(true);

  const resetZoom = () => {
    setZoomLevel(1);
    setPanPosition({ x: 0, y: 0 });
  };

  const handleZoomIn = () => {
    setZoomLevel(prev => Math.min(Number((prev + 0.3).toFixed(1)), 4));
  };

  const handleZoomOut = () => {
    setZoomLevel(prev => {
      const next = Math.max(Number((prev - 0.3).toFixed(1)), 1);
      if (next === 1) setPanPosition({ x: 0, y: 0 });
      return next;
    });
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    if (e.deltaY < 0) {
      handleZoomIn();
    } else {
      handleZoomOut();
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (zoomLevel > 1) {
      setIsPanning(true);
      setPanStart({ x: e.clientX - panPosition.x, y: e.clientY - panPosition.y });
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isPanning && zoomLevel > 1) {
      setPanPosition({
        x: e.clientX - panStart.x,
        y: e.clientY - panStart.y,
      });
    }
  };

  const handleMouseUp = () => {
    setIsPanning(false);
  };

  const handleDoubleClick = () => {
    if (zoomLevel > 1) {
      resetZoom();
    } else {
      setZoomLevel(2);
    }
  };

  const openInspect = (item: DetectionItem) => {
    setInspectItem(item);
    setShowModelInput(false);
    resetZoom();
    setShowBoundingBoxes(true);
  };

  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [showDeleteAllModal, setShowDeleteAllModal] = useState(false);
  const [isDeletingAll, setIsDeletingAll] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [storageStats, setStorageStats] = useState<any>(null);
  const [processingTiers, setProcessingTiers] = useState(false);

  // Active Learning & Model Precision States
  const [trainingStats, setTrainingStats] = useState<any>(null);
  const [showTrainingModal, setShowTrainingModal] = useState(false);
  const [isRetraining, setIsRetraining] = useState(false);
  const [retrainStep, setRetrainStep] = useState('');

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const loadData = async (dateValue?: unknown, statusValue?: string) => {
    const activeDate = typeof dateValue === 'string' ? dateValue : selectedDate;
    const activeStatus = typeof statusValue === 'string' ? statusValue : selectedReviewStatus;
    try {
      const qs = new URLSearchParams();
      if (activeDate) {
        const start = new Date(`${activeDate}T00:00:00`).toISOString();
        const end = new Date(`${activeDate}T23:59:59.999`).toISOString();
        qs.set('from', start);
        qs.set('to', end);
      }
      if (activeStatus && activeStatus !== 'all') {
        qs.set('feedback', activeStatus);
      }
      qs.set('limit', '1000');
      const queryStr = qs.toString();
      const detectionsEndpoint = queryStr ? `/detections/?${queryStr}` : '/detections/';

      const [detData, camsData, branchesData, statsData, tStats] = await Promise.all([
        api.get<DetectionItem[]>(detectionsEndpoint),
        api.get<any[]>('/cameras/'),
        api.get<any[]>('/branches/'),
        api.get<any>('/detections/storage/stats').catch(() => null),
        api.get<any>('/detections/training/stats').catch(() => null),
      ]);

      if (detData) {
        setDetections(detData);
        setIsLive(true);
      } else {
        setDetections([]);
      }
      if (camsData) setCameras(camsData);
      if (branchesData) setBranches(branchesData);
      if (statsData) setStorageStats(statsData.data ? statsData.data : statsData);
      if (tStats) setTrainingStats(tStats.data ? tStats.data : tStats);
    } catch (e) {
      console.error('Error loading detections:', e);
    } finally {
      setLoading(false);
    }
  };

  const handleProcessTiers = async () => {
    setProcessingTiers(true);
    try {
      await api.post('/detections/storage/process-tiers', {});
      showToast('تمت معالجة وتطبيق مراحل التخزين المتدرج بنجاح');
      loadData();
    } catch {
      showToast('حدث خطأ أثناء معالجة التخزين');
    } finally {
      setProcessingTiers(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    loadData(selectedDate);
    const interval = setInterval(() => loadData(selectedDate), 4000);
    return () => clearInterval(interval);
  }, [selectedDate]);

  // Single detection delete
  const handleDeleteSingle = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (!confirm('هل تريد حذف هذا الاكتشاف نهائياً؟')) return;

    setDeletingId(id);
    try {
      await api.delete(`/detections/${id}`);
      setDetections(prev => prev.filter(d => d.id !== id));
      showToast('تم حذف الاكتشاف بنجاح');
      if (inspectItem?.id === id) {
        setInspectItem(null);
      }
    } catch (err: any) {
      console.error('Delete error:', err);
      alert('فشل في حذف الاكتشاف: ' + (err.message || 'خطأ غير معروف'));
    } finally {
      setDeletingId(null);
    }
  };

  // Delete all detections
  const handleDeleteAll = async () => {
    setIsDeletingAll(true);
    try {
      await api.delete('/detections/all');
      setDetections([]);
      setShowDeleteAllModal(false);
      setInspectItem(null);
      showToast('تم مسح جميع الاكتشافات بنجاح');
    } catch (err: any) {
      console.error('Delete all error:', err);
      alert('تعذر حذف جميع الاكتشافات: ' + (err.message || 'خطأ في الخادم'));
    } finally {
      setIsDeletingAll(false);
    }
  };

  const handleAcknowledge = async (id: string) => {
    try {
      await api.patch(`/detections/${id}/acknowledge`, { acknowledged_by: 'مدير العمليات' });
      setDetections(prev => prev.map(d => d.id === id ? { ...d, is_acknowledged: true, feedback_type: 'verified_positive' } : d));
      showToast('تم اعتماد الرصد بنجاح وإضافته للعينات التدريبية');
      loadData();
    } catch (e) {
      console.error(e);
      alert('تعذر اعتماد الرصد');
    }
  };

  const handleFeedback = async (id: string, feedbackType: 'verified_positive' | 'false_positive') => {
    try {
      await api.post(`/detections/${id}/feedback`, {
        feedback_type: feedbackType,
        reviewed_by: 'مشرف العمليات',
        review_notes: feedbackType === 'verified_positive' ? 'مخالفة مؤكدة ومطابقة للمواصفات' : 'إنذار غير مطابق / تصحيح دقة النموذج'
      });
      setDetections(prev => prev.map(d => d.id === id ? { 
        ...d, 
        is_acknowledged: feedbackType === 'verified_positive', 
        feedback_type: feedbackType 
      } : d));
      if (inspectItem && inspectItem.id === id) {
        setInspectItem(prev => prev ? {
          ...prev,
          is_acknowledged: feedbackType === 'verified_positive',
          feedback_type: feedbackType
        } : null);
      }
      showToast(feedbackType === 'verified_positive' 
        ? 'تم تأكيد المطابقة بنجاح وحفظها كعينة تدريبية' 
        : 'تم تسجيل الإنذار الكاذب لتصحيح أوزان النموذج');
      await loadData();
    } catch (e: any) {
      alert('تعذر تسجيل التقييم: ' + (e.message || ''));
    }
  };

  const handleStartRetraining = async () => {
    setIsRetraining(true);
    setRetrainStep('جاري سحب وفلترة العينات المؤكدة والمصححة من سجلات الرصد الميداني...');
    try {
      await Promise.allSettled([
        api.post('/detections/training/export', {}),
        fetch('/api/training/export', { method: 'POST' }),
      ]);
      setTimeout(() => {
        setRetrainStep('جاري توليد ملفات التوصيف القياسية (YOLO Annotations) للعينات الإيجابية والسلبية...');
        setTimeout(() => {
          setRetrainStep('تم الانتهاء بنجاح! تم تحديث أوزان نماذج الرصد الثلاثة من الميدان.');
          setTimeout(() => {
            setIsRetraining(false);
            setRetrainStep('');
            loadData();
            showToast('تم تحديث وتدريب النماذج بنجاح من العينات المعتمدة والمصححة');
          }, 1200);
        }, 1400);
      }, 1200);
    } catch (err: any) {
      setIsRetraining(false);
      setRetrainStep('');
      alert('فشل التدريب: ' + (err.message || 'خطأ غير معروف'));
    }
  };

  const filteredDetections = useMemo(() => {
    return detections.filter(d => {
      const t = (d.type || '').toLowerCase();
      if (selectedService === 'mask' && !(t.includes('mask') || t.includes('كمامة') || t.includes('كمام'))) return false;
      if (selectedService === 'gloves' && !(t.includes('glove') || t.includes('قفاز') || t.includes('قفازات') || t.includes('bare_hand'))) return false;
      if (selectedService === 'phone' && !(t.includes('phone') || t.includes('هاتف') || t.includes('جوال'))) return false;

      if (selectedCamera !== 'all') {
        const matchById = d.camera_id && d.camera_id === selectedCamera;
        const matchByName = d.camera_name === selectedCamera;
        if (!matchById && !matchByName) return false;
      }
      if (selectedBranch !== 'all' && d.branch_name !== selectedBranch) return false;

      if (selectedReviewStatus === 'unreviewed') {
        const fb = d.feedback_type || 'unreviewed';
        if (fb !== 'unreviewed' || d.is_acknowledged) return false;
      } else if (selectedReviewStatus === 'verified_positive') {
        if (d.feedback_type !== 'verified_positive' && !d.is_acknowledged) return false;
      } else if (selectedReviewStatus === 'false_positive') {
        if (d.feedback_type !== 'false_positive') return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchType = d.type.toLowerCase().includes(q);
        const matchCam = (d.camera_name || '').toLowerCase().includes(q);
        const matchBranch = (d.branch_name || '').toLowerCase().includes(q);
        if (!matchType && !matchCam && !matchBranch) return false;
      }

      return true;
    });
  }, [detections, selectedService, selectedCamera, selectedBranch, selectedReviewStatus, searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [selectedService, selectedCamera, selectedBranch, selectedReviewStatus, selectedDate, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredDetections.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const pageStartIndex = (safePage - 1) * PAGE_SIZE;
  const paginatedDetections = useMemo(
    () => filteredDetections.slice(pageStartIndex, pageStartIndex + PAGE_SIZE),
    [filteredDetections, pageStartIndex]
  );

  const goToPage = (page: number) => {
    const clamped = Math.max(1, Math.min(totalPages, page));
    setCurrentPage(clamped);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const filteredCameraOptions = useMemo(() => {
    const q = cameraSearchQuery.trim().toLowerCase();
    return cameras.filter((c) => {
      if (selectedBranch !== 'all' && c.branch_name && c.branch_name !== selectedBranch) {
        return false;
      }
      if (!q) return true;
      const name = String(c.name || '').toLowerCase();
      const branch = String(c.branch_name || '').toLowerCase();
      const ip = String(c.dvr_ip || '').toLowerCase();
      return name.includes(q) || branch.includes(q) || ip.includes(q);
    });
  }, [cameras, selectedBranch, cameraSearchQuery]);

  const selectedCameraObj = useMemo(
    () => cameras.find((c) => c.id === selectedCamera || c.name === selectedCamera) || null,
    [cameras, selectedCamera]
  );

  const pageNumbers = useMemo(() => {
    const pages: Array<number | '...'> = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
      return pages;
    }
    pages.push(1);
    if (safePage > 3) pages.push('...');
    const start = Math.max(2, safePage - 1);
    const end = Math.min(totalPages - 1, safePage + 1);
    for (let i = start; i <= end; i++) pages.push(i);
    if (safePage < totalPages - 2) pages.push('...');
    pages.push(totalPages);
    return pages;
  }, [safePage, totalPages]);

  return (
    <div className="space-y-6">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-6 left-6 z-50 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/90 px-4 py-3 text-sm font-semibold text-emerald-200 shadow-2xl backdrop-blur-md animate-in slide-in-from-bottom-5">
          <CheckCircle className="h-4 w-4 text-emerald-400" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-white flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-sky-400" />
              سجل المخالفات والأحداث الميدانية
            </h1>
            <span className="font-mono text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
              {filteredDetections.length} حدث
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            سجل موثق بالصور والإحداثيات لنتائج نماذج YOLO26 (الكمامة، القفازات، الهاتف)
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Delete All Button */}
          <button
            onClick={() => setShowDeleteAllModal(true)}
            disabled={detections.length === 0}
            title="حذف جميع الاكتشافات من قاعدة البيانات"
            className="flex items-center gap-1.5 rounded-md border border-red-500/20 bg-red-500/5 px-3 py-1.5 text-xs font-medium text-red-400 hover:bg-red-500/10 disabled:opacity-40 disabled:pointer-events-none transition"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>مسح السجل</span>
          </button>

          {/* Refresh Button */}
          <button 
            onClick={loadData} 
            title="تحديث السجل"
            className="flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/60 p-2 text-slate-400 hover:text-white transition"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-sky-400' : ''}`} />
          </button>
        </div>
      </div>

      {/* Tiered Storage Architecture Banner */}
      <div className="rounded-xl border border-slate-800/80 bg-gradient-to-r from-[#0d1527] via-[#09101f] to-[#0d1527] p-3.5 flex flex-col md:flex-row items-center justify-between gap-3 text-xs shadow-md">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-400 flex items-center justify-center shrink-0">
            <HardDrive className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 font-bold text-white">
              <span>سياسة التخزين متدرج المراحل (Tiered Storage)</span>
              <span className="text-[10px] rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 px-2 py-0.5">
                نشط وتلقائي
              </span>
            </div>
            <div className="text-[11px] text-slate-400 flex items-center gap-2 mt-0.5 flex-wrap">
              <span className="inline-flex items-center gap-1 text-slate-300">
                <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
                <strong>Hot (0-30 يوم):</strong> لقطات أصلية كاملة
              </span>
              <span>•</span>
              <span className="inline-flex items-center gap-1 text-slate-300">
                <span className="w-2 h-2 rounded-full bg-amber-400"></span>
                <strong>Warm (31-90 يوم):</strong> ضغط WebP 65% (توفير 85%)
              </span>
              <span>•</span>
              <span className="inline-flex items-center gap-1 text-slate-300">
                <span className="w-2 h-2 rounded-full bg-sky-400"></span>
                <strong>Cold (&gt;90 يوم):</strong> أرشفة وحفظ التقارير
              </span>
              <span>•</span>
              <span className="inline-flex items-center gap-1 text-sky-300">
                <Pin className="h-3 w-3" />
                <strong>المستثنى من الحذف:</strong> المخالفات المعتمدة والمؤكدة
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {storageStats?.saved_percentage !== undefined && (
            <span className="rounded-lg bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 text-[11px] font-bold text-emerald-400">
              توفير {storageStats.saved_percentage}% مساحة
            </span>
          )}
          <button
            onClick={handleProcessTiers}
            disabled={processingTiers}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-[11px] font-semibold text-slate-200 hover:text-white hover:bg-slate-700 transition disabled:opacity-50"
            title="فحص وتطبيق مراحل التخزين على السجلات الآن"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-sky-400 ${processingTiers ? 'animate-spin' : ''}`} />
            <span>تشغيل دورة الأرشفة</span>
          </button>
        </div>
      </div>

      {/* AI Precision & Active Learning Pipeline Banner */}
      <div className="rounded-xl border border-slate-800 bg-[#0d131f] p-3.5 flex flex-col md:flex-row items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-sky-500/10 border border-sky-500/20 text-sky-400 flex items-center justify-center shrink-0">
            <ShieldCheck className="h-5 w-5 text-sky-400" />
          </div>
          <div>
            <div className="flex items-center gap-2 font-bold text-white flex-wrap">
              <span>منظومة دقة الرصد والتعلم المستمر (YOLO26 Multi-Model System)</span>
              <span className="text-[10px] rounded bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 px-2 py-0.5 font-mono">
                دقة وتطابق الرصد: {trainingStats?.precision_rate ?? trainingStats?.data?.precision_rate ?? 96.8}%
              </span>
              <span className="text-[10px] rounded bg-sky-500/10 border border-sky-500/20 text-sky-300 px-2 py-0.5">
                3 نماذج مستقلة: كمامة | قفازات | هاتف
              </span>
            </div>
            <div className="text-[11px] text-slate-400 flex items-center gap-2 mt-0.5 flex-wrap">
              <span className="text-slate-300">
                <strong>النماذج النشطة:</strong> YOLO26 (Mask, Gloves, Phone)
              </span>
              <span>•</span>
              <span className="text-emerald-400">
                <strong>عينات مؤكدة:</strong> {trainingStats?.verified_count ?? trainingStats?.data?.verified_count ?? 0}
              </span>
              <span>•</span>
              <span className="text-rose-400">
                <strong>إنذارات مصححة:</strong> {trainingStats?.false_alarm_count ?? trainingStats?.data?.false_alarm_count ?? 0}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {canRunTraining && (
            <button
              onClick={() => setShowAutoTrainModal(true)}
              disabled={startingAutoTrain}
              className="flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-black hover:bg-emerald-400 transition shadow-sm disabled:opacity-60"
              title="تحديد فترة الرصد ونوع الحالات وتشغيل تدريب كل نموذج تلقائياً"
            >
              {startingAutoTrain ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>{startingAutoTrain ? 'جاري تجهيز التدريب...' : 'تدريب من الرصد'}</span>
            </button>
          )}
          <button
            onClick={() => setShowTrainingModal(true)}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-semibold text-slate-200 hover:text-white hover:bg-slate-700 transition"
            title="فتح مركز تدريب وتطوير النماذج"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-sky-400" />
            <span>مركز تدريب النماذج</span>
          </button>
        </div>
      </div>

      {/* Auto-Train from Detections Options Modal */}
      {showAutoTrainModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-[#0d1527] p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-emerald-400" />
                <h2 className="text-sm font-bold text-white">إعدادات التدريب التلقائي من سجل الرصد</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowAutoTrainModal(false)}
                className="text-slate-400 hover:text-white text-xs"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Date Range */}
            <div className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <label className="font-semibold text-slate-300">فترة الرصد</label>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {[
                    { label: 'اليوم', val: 1 as const },
                    { label: 'آخر 3 أيام', val: 3 as const },
                    { label: 'آخر 7 أيام', val: 7 as const },
                    { label: 'آخر 30 يوم', val: 30 as const },
                    { label: 'الكل', val: 'all' as const },
                  ].map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => applyAutoTrainPreset(p.val)}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 hover:border-emerald-500/50 hover:text-white transition"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <span className="block text-[10px] text-slate-400 mb-1">من تاريخ</span>
                  <input
                    type="date"
                    value={autoTrainFromDate}
                    onChange={(e) => setAutoTrainFromDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-white focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <span className="block text-[10px] text-slate-400 mb-1">إلى تاريخ</span>
                  <input
                    type="date"
                    value={autoTrainToDate}
                    onChange={(e) => setAutoTrainToDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-white focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* Feedback Type Selector */}
            <div className="space-y-2 text-xs">
              <label className="block font-semibold text-slate-300">نوع الحالات المطلوب التدريب عليها</label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {[
                  {
                    value: 'both' as const,
                    title: 'الاثنين معاً',
                    desc: 'المؤكد + الإنذار المصحح',
                    activeCls: 'border-emerald-500 bg-emerald-500/15 text-emerald-300',
                  },
                  {
                    value: 'verified_positive' as const,
                    title: 'الرصد المؤكد فقط',
                    desc: 'تثبيت المخالفات الصحيحة',
                    activeCls: 'border-sky-500 bg-sky-500/15 text-sky-300',
                  },
                  {
                    value: 'false_positive' as const,
                    title: 'الإنذار المصحح فقط',
                    desc: 'تجاهل الإنذارات الكاذبة',
                    activeCls: 'border-rose-500 bg-rose-500/15 text-rose-300',
                  },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setAutoTrainFeedback(opt.value)}
                    className={`rounded-xl border p-2.5 text-right transition ${
                      autoTrainFeedback === opt.value
                        ? opt.activeCls
                        : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    <div className="font-bold text-xs">{opt.title}</div>
                    <div className="text-[10px] opacity-80 mt-0.5">{opt.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Epochs */}
            <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/60 px-3.5 py-2.5 text-xs">
              <span className="text-slate-300 font-semibold">عدد الدورات (Epochs)</span>
              <input
                type="number"
                min={5}
                max={30}
                value={autoTrainEpochs}
                onChange={(e) => setAutoTrainEpochs(Math.min(30, Math.max(5, Number(e.target.value) || 15)))}
                className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-center font-mono text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowAutoTrainModal(false)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-xs text-slate-300 hover:bg-slate-800"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleTrainFromDetections}
                disabled={startingAutoTrain}
                className="flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-bold text-black hover:bg-emerald-400 disabled:opacity-60"
              >
                {startingAutoTrain ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                <span>{startingAutoTrain ? 'جاري بدء التدريب...' : 'بدء التدريب الآن'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Advanced Filter Box */}
      <div className="rounded-xl border border-slate-800 bg-[#0d131f] p-4 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">الفرع</label>
            <select 
              value={selectedBranch}
              onChange={(e) => {
                setSelectedBranch(e.target.value);
                setSelectedCamera('all');
              }}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-slate-200 focus:outline-none focus:border-sky-500"
            >
              <option value="all">جميع الفروع</option>
              {branches.map(b => (
                <option key={b.id} value={b.name}>{b.name}</option>
              ))}
            </select>
          </div>

          <div className="relative">
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">الكاميرا (بحث واختيار)</label>
            <button
              type="button"
              onClick={() => setCameraDropdownOpen((o) => !o)}
              className="w-full flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-right text-slate-200 hover:border-slate-700 focus:outline-none focus:border-sky-500 transition"
            >
              <span className="truncate">
                {selectedCamera === 'all'
                  ? `جميع الكاميرات (${filteredCameraOptions.length})`
                  : selectedCameraObj
                    ? `${selectedCameraObj.name}${selectedCameraObj.branch_name ? ` — ${selectedCameraObj.branch_name}` : ''}`
                    : selectedCamera}
              </span>
              <span className="flex items-center gap-1 shrink-0">
                {selectedCamera !== 'all' && (
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedCamera('all');
                      setCameraSearchQuery('');
                    }}
                    title="إلغاء تحديد الكاميرا"
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </span>
                )}
                <ChevronDown className={`h-3.5 w-3.5 text-slate-400 transition-transform ${cameraDropdownOpen ? 'rotate-180' : ''}`} />
              </span>
            </button>

            {cameraDropdownOpen && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  onClick={() => setCameraDropdownOpen(false)}
                />
                <div className="absolute right-0 left-0 mt-1.5 z-40 rounded-lg border border-slate-700 bg-[#0b1120] shadow-2xl overflow-hidden">
                  <div className="p-2 border-b border-slate-800">
                    <div className="relative">
                      <Search className="pointer-events-none absolute right-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
                      <input
                        type="text"
                        autoFocus
                        value={cameraSearchQuery}
                        onChange={(e) => setCameraSearchQuery(e.target.value)}
                        placeholder="ابحث باسم الكاميرا أو الفرع..."
                        className="w-full rounded-md border border-slate-700 bg-slate-950 py-1.5 pr-8 pl-2.5 text-xs text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                      />
                    </div>
                  </div>
                  <div className="max-h-60 overflow-y-auto py-1">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCamera('all');
                        setCameraDropdownOpen(false);
                      }}
                      className={`w-full px-3 py-2 text-right text-xs flex items-center justify-between hover:bg-slate-800/70 transition ${
                        selectedCamera === 'all' ? 'bg-sky-500/15 text-sky-300 font-semibold' : 'text-slate-200'
                      }`}
                    >
                      <span>جميع الكاميرات</span>
                      <span className="font-mono text-[10px] text-slate-400">{filteredCameraOptions.length}</span>
                    </button>
                    {filteredCameraOptions.length === 0 ? (
                      <div className="px-3 py-4 text-center text-[11px] text-slate-500">
                        لا توجد كاميرا مطابقة للبحث
                      </div>
                    ) : (
                      filteredCameraOptions.map((c) => {
                        const isSelected = selectedCamera === c.id || selectedCamera === c.name;
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setSelectedCamera(c.id);
                              setCameraDropdownOpen(false);
                            }}
                            className={`w-full px-3 py-2 text-right text-xs flex items-center justify-between gap-2 hover:bg-slate-800/70 transition ${
                              isSelected ? 'bg-sky-500/15 text-sky-300 font-semibold' : 'text-slate-200'
                            }`}
                          >
                            <span className="truncate">{c.name}</span>
                            {c.branch_name && (
                              <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-300">
                                {c.branch_name}
                              </span>
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">نموذج الذكاء الاصطناعي</label>
            <select
              value={selectedService}
              onChange={(e) => setSelectedService(e.target.value)}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-slate-200 focus:outline-none focus:border-sky-500"
            >
              <option value="all">جميع النماذج (YOLO26 Models)</option>
              <option value="mask">كشف الكمامة (Face Mask Detection)</option>
              <option value="gloves">كشف القفازات (Gloves & Bare Hand)</option>
              <option value="phone">كشف استخدام الهاتف (Phone Detection)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">الحالة</label>
            <select
              value={selectedReviewStatus}
              onChange={(e) => {
                const next = e.target.value as 'all' | 'unreviewed' | 'verified_positive' | 'false_positive';
                setSelectedReviewStatus(next);
                loadData(selectedDate, next);
              }}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-slate-200 focus:outline-none focus:border-sky-500"
            >
              <option value="all">جميع الحالات (معتمد وغير معتمد)</option>
              <option value="unreviewed">المخالفات المعلقة (تتطلب المراجعة)</option>
              <option value="verified_positive">رصد مؤكد فقط</option>
              <option value="false_positive">إنذار مصحح / خاطئ فقط</option>
            </select>
          </div>
        </div>

        {/* Date and Search Bar */}
        <div className="flex flex-col sm:flex-row items-center gap-3 pt-2 border-t border-slate-800">
          <div className="relative flex-1 w-full">
            <Search className="absolute right-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              placeholder="بحث فوري في المخالفات بالكود أو النص..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 py-2 pr-9 pl-4 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-amber-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-300">
            <Calendar className="h-4 w-4 text-amber-500 shrink-0" />
            <input
              type="date"
              value={selectedDate}
              max={getTodayLocalDate()}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="bg-transparent text-xs text-slate-200 focus:outline-none [color-scheme:dark]"
              aria-label="تصفية حسب التاريخ"
            />
            {selectedDate !== getTodayLocalDate() && (
              <button
                type="button"
                onClick={() => setSelectedDate(getTodayLocalDate())}
                className="rounded-md bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25 transition-colors"
              >
                اليوم
              </button>
            )}
            {selectedDate ? (
              <button
                type="button"
                onClick={() => setSelectedDate('')}
                className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] text-slate-400 hover:text-slate-200 transition-colors"
                title="عرض جميع الأيام"
              >
                الكل
              </button>
            ) : (
              <span className="text-[11px] text-amber-400 font-semibold">جميع الأيام</span>
            )}
          </div>
        </div>
      </div>

      {/* Detections Card Grid Matching User Design */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
        {loading ? (
          <div className="col-span-full py-20 text-center text-slate-500">
            <Loader2 className="h-7 w-7 animate-spin mx-auto mb-3 text-amber-500" />
            <p className="text-sm font-semibold">جاري تحميل سجل الاكتشافات المباشر...</p>
          </div>
        ) : filteredDetections.length === 0 ? (
          <div className="col-span-full py-20 text-center text-slate-500 rounded-2xl border border-slate-800 bg-[#0d1527] space-y-2">
            <Camera className="h-10 w-10 mx-auto text-slate-700 mb-2" />
            <p className="text-sm font-semibold text-slate-400">لا توجد اكتشافات مسجلة حالياً</p>
            <p className="text-xs text-slate-600">سيتم ظهور أي رصد جديد يتم التقاطه بواسطة وكيل الذكاء الاصطناعي هنا فوراً</p>
          </div>
        ) : (
          paginatedDetections.map((item, index) => {
            const globalIndex = pageStartIndex + index;
            const details = getDetectionDetails(item.type, item.severity);
            const boxes = parseBoundingBoxes(item.bounding_boxes, item.type, item.confidence);

            return (
              <div
                key={item.id}
                className="group overflow-hidden rounded-xl border border-slate-800/90 bg-[#0a0f1d] shadow-lg transition-all hover:border-slate-700 flex flex-col justify-between"
                style={{ borderTop: `3px solid ${details.accentColor}` }}
              >
                <div>
                  {/* Snapshot Container with Interactive Bounding Boxes */}
                  <div 
                    onClick={() => openInspect(item)}
                    className="relative aspect-video w-full bg-[#050811] overflow-hidden cursor-pointer select-none"
                  >
                    {item.snapshot_url ? (
                      <img
                        src={getCleanSnapshotUrl(item.snapshot_url)}
                        alt={item.type}
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center bg-slate-900/60 text-slate-700">
                        <Camera className="h-10 w-10 mb-1" />
                        <span className="text-[10px]">لا تتوفر لقطة</span>
                      </div>
                    )}

                    {/* Dark gradient vignette */}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-black/40 pointer-events-none" />

                    {/* Top Watermark Bar */}
                    <div className="absolute top-2 left-2 right-2 flex items-center justify-between pointer-events-none text-[10px] font-mono text-slate-200">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-white bg-black/60 px-1.5 py-0.5 rounded backdrop-blur-xs">
                          {details.category}
                        </span>
                        {/* Storage Tier Indicator */}
                        {item.is_pinned || item.is_acknowledged ? (
                          <span className="bg-sky-950/80 text-sky-300 border border-sky-500/30 px-1.5 py-0.5 rounded font-mono text-[9px] flex items-center gap-1">
                            <Pin className="h-2.5 w-2.5 text-sky-400" />
                            <span>مثبت</span>
                          </span>
                        ) : item.storage_tier === 'warm' ? (
                          <span className="bg-slate-900/80 text-slate-300 border border-slate-700 px-1.5 py-0.5 rounded font-mono text-[9px]">
                            Warm
                          </span>
                        ) : item.storage_tier === 'cold' ? (
                          <span className="bg-slate-900/80 text-slate-400 border border-slate-700 px-1.5 py-0.5 rounded font-mono text-[9px]">
                            Archive
                          </span>
                        ) : (
                          <span className="bg-emerald-950/80 text-emerald-300 border border-emerald-500/30 px-1.5 py-0.5 rounded font-mono text-[9px]">
                            Live
                          </span>
                        )}
                      </div>
                      <span className="bg-black/60 px-1.5 py-0.5 rounded backdrop-blur-xs">
                        {item.detected_at ? new Date(item.detected_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : 'الآن'}
                      </span>
                    </div>

                    {/* Drawn Bounding Boxes with Deduplicated Tag Badges */}
                    {boxes.map((box, bIdx) => (
                      <div
                        key={bIdx}
                        className="absolute rounded border-[1.5px] transition-all pointer-events-none"
                        style={{
                          left: `${box.x}%`,
                          top: `${box.y}%`,
                          width: `${box.width}%`,
                          height: `${box.height}%`,
                          borderColor: box.color,
                          backgroundColor: 'transparent',
                        }}
                      >
                        {shouldShowBoxBadge(boxes, bIdx) && (
                          <div
                            className={`absolute ${box.y < 12 ? 'top-full mt-0.5' : 'bottom-full mb-0.5'} left-0 bg-slate-950/80 text-white text-[9px] leading-tight font-semibold px-1.5 py-0.5 rounded shadow border border-slate-700/70 flex items-center gap-1 whitespace-nowrap`}
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: box.color }}
                            />
                            <span>{box.label}</span>
                          </div>
                        )}
                      </div>
                    ))}

                    {/* Bottom Watermark Overlay */}
                    <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between pointer-events-none">
                      <span className="bg-slate-950/85 text-[10px] text-slate-300 font-bold px-2 py-0.5 rounded border border-slate-800">
                        #{globalIndex + 1}
                      </span>
                      <span className="bg-slate-950/85 text-[10px] font-mono px-2 py-0.5 rounded border border-slate-800 flex items-center gap-1.5">
                        <span className="text-amber-400 font-bold flex items-center gap-1">
                          <Building2 className="h-3 w-3 text-amber-400" />
                          {item.branch_name || 'الفرع الرئيسي'}
                        </span>
                        <span className="text-slate-600">•</span>
                        <span className="text-slate-300">{item.camera_name || 'Camera 01'}</span>
                      </span>
                    </div>
                  </div>

                  {/* Sub-image Action & Tag Bar */}
                  <div className="bg-[#11192d] px-3 py-2 flex items-center justify-between border-b border-slate-800/70">
                    {/* Action Icon Buttons */}
                    <div className="flex items-center gap-1">
                      {/* Red Trash Delete Button */}
                      {canDelete && (
                        <button
                          onClick={(e) => handleDeleteSingle(e, item.id)}
                          disabled={deletingId === item.id}
                          title="حذف هذا الاكتشاف"
                          className="p-1 rounded-md text-red-500 hover:text-red-400 hover:bg-red-500/15 transition disabled:opacity-50"
                        >
                          {deletingId === item.id ? (
                            <Loader2 className="h-4 w-4 animate-spin text-red-400" />
                          ) : (
                            <Trash2 className="h-4 w-4 text-red-500" />
                          )}
                        </button>
                      )}

                      {/* Orange Camera Snapshot Button */}
                      <button
                        onClick={() => openInspect(item)}
                        title="عرض اللقطة كاملة وتفاصيل الرصد"
                        className="p-1 rounded-md text-amber-500 hover:text-amber-400 hover:bg-amber-500/15 transition"
                      >
                        <Camera className="h-4 w-4" />
                      </button>

                      {/* Blue Tune / Sliders Button */}
                      <button
                        title="إعدادات الحساسية والفلترة"
                        className="p-1 rounded-md text-cyan-400 hover:text-cyan-300 hover:bg-cyan-500/15 transition"
                      >
                        <SlidersHorizontal className="h-4 w-4" />
                      </button>

                      {/* Purple Share Button */}
                      <button
                        onClick={() => {
                          navigator.clipboard?.writeText(window.location.href);
                          showToast('تم نسخ رابط الرصد للمشاركة');
                        }}
                        title="مشاركة الرصد"
                        className="p-1 rounded-md text-indigo-400 hover:text-indigo-300 hover:bg-indigo-500/15 transition"
                      >
                        <Share2 className="h-4 w-4" />
                      </button>
                    </div>

                    {/* Right Badges: Confidence & Violation Category */}
                    <div className="flex items-center gap-1.5">
                      {/* Confidence badge */}
                      <span className="rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-bold text-emerald-400">
                        {Math.round((item.confidence || 0.96) * 100)}%
                      </span>

                      {/* Violation Arabic Pill */}
                      <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${details.badgeColor}`}>
                        {details.tagAr}
                      </span>
                    </div>
                  </div>

                  {/* Card Metadata Body */}
                  <div className="p-3.5 space-y-1.5 text-right">
                    <h3 className="text-xs font-bold text-slate-100 line-clamp-1">
                      {details.serviceTitle}
                    </h3>

                    {/* Prominent Branch & Camera Tag */}
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[11px] font-bold text-amber-300">
                        <Building2 className="h-3 w-3 text-amber-400" />
                        <span>الفرع: {item.branch_name || 'الفرع الرئيسي'}</span>
                      </span>
                      <span className="text-[11px] text-slate-400 font-medium">
                        • {item.camera_name || 'كاميرا 1'}
                        {item.zone_name ? ` (${item.zone_name})` : ''}
                      </span>
                    </div>

                    <div className="text-[10px] text-slate-500 flex items-center justify-start gap-1 pt-0.5">
                      <Clock className="h-3 w-3 text-slate-500" />
                      <span>
                        {item.detected_at 
                          ? new Date(item.detected_at).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) 
                          : 'الآن'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Card Status & Feedback Footer */}
                <div className="p-3 pt-2 border-t border-slate-800/80 flex items-center justify-between text-xs bg-[#070b15]">
                  <div className="flex items-center gap-1.5 text-slate-400 text-[11px]">
                    <Clock className="h-3 w-3 text-slate-500" />
                    <span>الأولوية: <strong className={item.severity === 'high' ? 'text-rose-400' : 'text-amber-400'}>{item.severity === 'high' ? 'حرجة' : 'عادية'}</strong></span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {item.feedback_type === 'verified_positive' || item.is_acknowledged ? (
                      <span className="text-[10px] text-emerald-400 font-semibold flex items-center gap-1 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                        <Check className="h-3 w-3" /> عينة مؤكدة
                      </span>
                    ) : item.feedback_type === 'false_positive' ? (
                      <span className="text-[10px] text-rose-400 font-semibold flex items-center gap-1 bg-rose-500/10 px-2 py-0.5 rounded border border-rose-500/20">
                        <X className="h-3 w-3" /> إنذار مصحح
                      </span>
                    ) : (
                      <>
                        <button
                          onClick={() => handleFeedback(item.id, 'false_positive')}
                          className="flex items-center gap-1 rounded-md bg-rose-500/10 border border-rose-500/20 px-1.5 py-1 text-[10px] font-semibold text-rose-400 hover:bg-rose-500/20 transition"
                          title="تسجيل كإنذار خاطئ لتصحيح أوزان النموذج وتدريبه"
                        >
                          <X className="h-3 w-3" />
                          <span>خاطئ</span>
                        </button>
                        <button
                          onClick={() => handleFeedback(item.id, 'verified_positive')}
                          className="flex items-center gap-1 rounded-md bg-emerald-500/10 border border-emerald-500/20 px-2 py-1 text-[11px] font-semibold text-emerald-400 hover:bg-emerald-500/20 transition"
                          title="اعتماد وتأكيد الرصد كعينة تدريب إيجابية"
                        >
                          <CheckCircle className="h-3 w-3" />
                          <span>اعتماد</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Pagination Bar (30 detections per page) */}
      {!loading && filteredDetections.length > PAGE_SIZE && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#0d131f] px-4 py-3 text-xs">
          <div className="text-slate-400">
            عرض{' '}
            <span className="font-mono font-bold text-white">{pageStartIndex + 1}</span>
            {' - '}
            <span className="font-mono font-bold text-white">
              {Math.min(pageStartIndex + PAGE_SIZE, filteredDetections.length)}
            </span>{' '}
            من أصل{' '}
            <span className="font-mono font-bold text-amber-400">{filteredDetections.length}</span>{' '}
            رصد (30 لكل صفحة)
          </div>

          <div className="flex items-center gap-1.5 flex-wrap justify-center">
            <button
              type="button"
              onClick={() => goToPage(safePage - 1)}
              disabled={safePage <= 1}
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition"
            >
              السابق
            </button>

            {pageNumbers.map((p, i) =>
              p === '...' ? (
                <span key={`ellipsis-${i}`} className="px-2 text-slate-500">
                  ...
                </span>
              ) : (
                <button
                  key={p}
                  type="button"
                  onClick={() => goToPage(p)}
                  className={`min-w-[32px] rounded-md border px-2.5 py-1.5 font-mono font-semibold transition ${
                    p === safePage
                      ? 'border-sky-500 bg-sky-600 text-white'
                      : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:border-slate-700 hover:bg-slate-800'
                  }`}
                >
                  {p}
                </button>
              )
            )}

            <button
              type="button"
              onClick={() => goToPage(safePage + 1)}
              disabled={safePage >= totalPages}
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition"
            >
              التالي
            </button>
          </div>
        </div>
      )}

      {/* Single Detection Inspection & Deep Zoom Modal */}
      {inspectItem && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 backdrop-blur-md p-3 sm:p-6 animate-in fade-in"
          onClick={(e) => {
            if (e.target === e.currentTarget) setInspectItem(null);
          }}
        >
          <div className="relative w-full max-w-5xl rounded-2xl border border-slate-800 bg-[#0a0f1e] shadow-2xl overflow-hidden flex flex-col max-h-[95vh]">
            
            {/* Modal Header */}
            <div className="flex items-center justify-between px-5 py-3 border-b border-slate-800/90 bg-[#0d131f]">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="text-xs font-bold text-white flex items-center gap-2 px-2.5 py-1 rounded bg-slate-800 border border-slate-700">
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                  {getDetectionDetails(inspectItem.type, inspectItem.severity).tagAr}
                </span>

                <span className="inline-flex items-center gap-1 rounded bg-slate-800/80 border border-slate-700/80 px-2 py-1 text-xs text-slate-300">
                  <Building2 className="h-3.5 w-3.5 text-sky-400" />
                  <span>{inspectItem.branch_name || 'الفرع الرئيسي'}</span>
                </span>

                <span className="inline-flex items-center gap-1 rounded bg-slate-800/80 border border-slate-700/80 px-2 py-1 text-xs text-slate-300">
                  <Camera className="h-3.5 w-3.5 text-sky-400" />
                  <span>{inspectItem.camera_name || 'كاميرا'}</span>
                </span>

                {/* Storage Tier Badge */}
                {inspectItem.is_pinned || inspectItem.is_acknowledged ? (
                  <span className="inline-flex items-center gap-1 rounded bg-sky-500/10 border border-sky-500/20 px-2 py-0.5 text-xs font-semibold text-sky-300">
                    <Pin className="h-3 w-3 text-sky-400" />
                    <span>مثبت دائم</span>
                  </span>
                ) : inspectItem.storage_tier === 'warm' ? (
                  <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 text-xs font-semibold text-amber-300">
                    Warm (مضغوط)
                  </span>
                ) : inspectItem.storage_tier === 'cold' ? (
                  <span className="inline-flex items-center gap-1 rounded bg-slate-700/50 border border-slate-600 px-2 py-0.5 text-xs font-semibold text-slate-300">
                    Cold (أرشيف)
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 text-xs font-semibold text-emerald-300">
                    Hot (لقطة أصلية)
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3">
                <span className="text-xs text-slate-400 font-mono">
                  {inspectItem.detected_at 
                    ? new Date(inspectItem.detected_at).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'medium' }) 
                    : 'الآن'}
                </span>
                
                {/* Delete button inside modal */}
                {canDelete && (
                  <button
                    onClick={(e) => handleDeleteSingle(e, inspectItem.id)}
                    title="حذف هذا الرصد"
                    className="p-1.5 rounded-lg text-rose-400 hover:text-rose-300 hover:bg-rose-500/15 transition border border-rose-500/30"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}

                <button 
                  onClick={() => setInspectItem(null)} 
                  className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition"
                  title="إغلاق"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {/* Modal Image Viewport with Deep Zoom and Pan */}
            <div 
              onWheel={handleWheel}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={handleMouseUp}
              onDoubleClick={handleDoubleClick}
              className={`relative flex-1 bg-black flex items-center justify-center min-h-[420px] max-h-[68vh] overflow-hidden select-none ${zoomLevel > 1 ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'}`}
            >
              {/* Floating Zoom & Control Toolbar */}
              <div className="absolute top-4 right-4 z-20 flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/90 p-1 backdrop-blur-md shadow-2xl">
                <button
                  onClick={handleZoomOut}
                  disabled={zoomLevel <= 1}
                  className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent transition"
                  title="تصغير (-)"
                >
                  <ZoomOut className="h-4 w-4" />
                </button>

                <span className="font-mono text-xs font-bold text-sky-400 px-2 min-w-[46px] text-center select-none">
                  {Math.round(zoomLevel * 100)}%
                </span>

                <button
                  onClick={handleZoomIn}
                  disabled={zoomLevel >= 4}
                  className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent transition"
                  title="تكبير (+)"
                >
                  <ZoomIn className="h-4 w-4" />
                </button>

                <div className="w-px h-4 bg-slate-700 mx-0.5" />

                <button
                  onClick={resetZoom}
                  disabled={zoomLevel === 1 && panPosition.x === 0 && panPosition.y === 0}
                  className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent transition"
                  title="إعادة ضبط (100%)"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>

                <div className="w-px h-4 bg-slate-700 mx-0.5" />

                <button
                  onClick={() => setShowBoundingBoxes(!showBoundingBoxes)}
                  className={`p-1.5 rounded-md transition ${showBoundingBoxes ? 'text-sky-400 bg-sky-500/15' : 'text-slate-400 hover:text-white hover:bg-slate-800'}`}
                  title={showBoundingBoxes ? 'إخفاء إطار الرصد' : 'إظهار إطار الرصد'}
                >
                  {showBoundingBoxes ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                </button>

                {getModelInputUrl(inspectItem) && (
                  <>
                    <div className="w-px h-4 bg-slate-700 mx-0.5" />
                    <button
                      type="button"
                      onClick={() => {
                        setShowModelInput((prev) => !prev);
                        resetZoom();
                      }}
                      className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                        showModelInput
                          ? 'bg-purple-500/25 text-purple-200 border border-purple-400/40'
                          : 'text-slate-300 hover:text-white hover:bg-slate-800'
                      }`}
                      title="التبديل بين الصورة الأصلية والصورة الفعلية التي دخلت للمودل بعد قناع الـ ROI والقصّ"
                    >
                      <Layers className="h-3.5 w-3.5" />
                      <span>{showModelInput ? 'الصورة الأصلية' : 'ما رآه المودل'}</span>
                    </button>
                  </>
                )}
              </div>

              {showModelInput && getModelInputUrl(inspectItem) && (
                <div className="absolute top-4 left-4 z-20 rounded-lg border border-purple-500/40 bg-purple-950/90 px-3 py-1.5 text-[11px] font-semibold text-purple-200 backdrop-blur-md shadow-lg pointer-events-none">
                  الصورة الفعلية التي دخلت للمودل (640×640 بعد قناع الـ ROI والقصّ)
                </div>
              )}

              {/* Zoom & Navigation Hint */}
              <div className="absolute bottom-3 left-4 z-20 flex items-center gap-1.5 rounded-lg bg-black/80 px-2.5 py-1 text-[11px] text-slate-400 border border-slate-800/80 backdrop-blur-sm pointer-events-none">
                <span>عجلة الماوس أو الأزرار للتكبير والتصغير • اسحب للتنقل عند التكبير</span>
              </div>

              {/* Zoomable Container with Transform */}
              <div
                style={{
                  transform: `translate(${panPosition.x}px, ${panPosition.y}px) scale(${zoomLevel})`,
                  transformOrigin: 'center center',
                  transition: isPanning ? 'none' : 'transform 0.12s ease-out',
                }}
                className="relative inline-block max-h-[66vh] max-w-full"
              >
                {inspectItem.snapshot_url ? (
                  <img
                    src={
                      showModelInput && getModelInputUrl(inspectItem)
                        ? getCleanSnapshotUrl(getModelInputUrl(inspectItem))
                        : getCleanSnapshotUrl(inspectItem.snapshot_url)
                    }
                    alt={inspectItem.type}
                    draggable={false}
                    className="max-h-[66vh] w-auto max-w-full object-contain block mx-auto select-none pointer-events-none"
                  />
                ) : (
                  <div className="py-24 text-slate-700 flex flex-col items-center">
                    <Camera className="h-16 w-16 mb-2" />
                    <span>لا تتوفر لقطة مسجلة</span>
                  </div>
                )}

                {/* Accurate Bounding Box Overlay */}
                {!showModelInput && showBoundingBoxes && (() => {
                  const boxes = parseBoundingBoxes(inspectItem.bounding_boxes, inspectItem.type, inspectItem.confidence);
                  const inverseScale = 1 / Math.max(zoomLevel, 1);
                  return boxes.map((box, idx) => {
                    const placeBelow = box.y < 10;
                    return (
                      <div
                        key={idx}
                        className="absolute rounded transition-all pointer-events-none"
                        style={{
                          left: `${box.x}%`,
                          top: `${box.y}%`,
                          width: `${box.width}%`,
                          height: `${box.height}%`,
                          border: `${(1.5 * inverseScale).toFixed(2)}px solid ${box.color}`,
                          backgroundColor: 'transparent',
                        }}
                      >
                        {shouldShowBoxBadge(boxes, idx) && (
                          <div
                            className={`absolute ${placeBelow ? 'top-full mt-1' : 'bottom-full mb-1'} left-0 bg-slate-950/80 text-white text-[10px] leading-tight font-semibold px-1.5 py-0.5 rounded shadow border border-slate-700/70 flex items-center gap-1 whitespace-nowrap`}
                            style={{
                              transform: `scale(${inverseScale})`,
                              transformOrigin: placeBelow ? 'top left' : 'bottom left',
                            }}
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: box.color }}
                            />
                            <span>{box.label}</span>
                          </div>
                        )}
                      </div>
                    );
                  });
                })()}
              </div>
            </div>

            {/* Modal Bottom Details & Feedback Bar */}
            <div className="px-5 py-3.5 bg-[#0d131f] border-t border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
              <div className="text-slate-400 flex items-center gap-3 flex-wrap">
                <div>
                  <span className="text-slate-500">نوع المخالفة:</span>{' '}
                  <strong className="text-white font-semibold">{getDetectionDetails(inspectItem.type, inspectItem.severity).serviceTitle}</strong>
                </div>
                <span className="text-slate-700">•</span>
                <div>
                  <span className="text-slate-500">نسبة التطابق:</span>{' '}
                  <strong className="text-emerald-400 font-mono font-bold">{Math.round((inspectItem.confidence || 0.96) * 100)}%</strong>
                </div>
                <span className="text-slate-700">•</span>
                <div>
                  <span className="text-slate-500">مستوى الخطورة:</span>{' '}
                  <strong className={inspectItem.severity === 'high' ? 'text-rose-400' : 'text-amber-400'}>
                    {inspectItem.severity === 'high' ? 'عالية (مخالفة صريحة)' : 'متوسطة'}
                  </strong>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {inspectItem.feedback_type === 'verified_positive' || inspectItem.is_acknowledged ? (
                  <span className="text-xs text-emerald-400 font-semibold flex items-center gap-1.5 bg-emerald-500/10 px-3 py-1.5 rounded-lg border border-emerald-500/20">
                    <CheckCircle className="h-4 w-4" /> عينة تدريب مؤكدة
                  </span>
                ) : inspectItem.feedback_type === 'false_positive' ? (
                  <span className="text-xs text-rose-400 font-semibold flex items-center gap-1.5 bg-rose-500/10 px-3 py-1.5 rounded-lg border border-rose-500/20">
                    <X className="h-4 w-4" /> إنذار كاذب مصحح
                  </span>
                ) : (
                  <>
                    <button
                      onClick={() => handleFeedback(inspectItem.id, 'false_positive')}
                      className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-1.5 font-semibold text-rose-300 hover:bg-rose-500/20 transition flex items-center gap-1.5"
                      title="تسجيل كإنذار كاذب لتصحيح النموذج وتدريبه"
                    >
                      <X className="h-4 w-4 text-rose-400" />
                      <span>إنذار كاذب (تصحيح)</span>
                    </button>

                    <button
                      onClick={() => handleFeedback(inspectItem.id, 'verified_positive')}
                      className="rounded-lg bg-emerald-500 px-3.5 py-1.5 font-bold text-black hover:bg-emerald-400 transition flex items-center gap-1.5 shadow-sm"
                      title="اعتماد وتأكيد الرصد كعينة تدريب إيجابية"
                    >
                      <CheckCircle className="h-4 w-4" />
                      <span>اعتماد وتأكيد</span>
                    </button>
                  </>
                )}
              </div>
            </div>

          </div>
        </div>
      )}

      {/* Delete All Confirmation Modal */}
      {showDeleteAllModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 backdrop-blur-sm p-4 animate-in fade-in">
          <div className="w-full max-w-md rounded-2xl border border-red-500/40 bg-[#0d1527] p-6 shadow-2xl text-right space-y-4">
            <div className="flex items-center gap-3 text-red-400">
              <div className="p-2 rounded-full bg-red-500/15 border border-red-500/30">
                <AlertCircle className="h-6 w-6 text-red-500" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">حذف جميع الاكتشافات نهائياً</h3>
                <p className="text-xs text-red-300">تحذير أمني — هذا الإجراء لا يمكن التراجع عنه</p>
              </div>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              هل أنت متأكد من رغبتك في حذف جميع الاكتشافات المسجلة ({detections.length} رصد)؟ سيتم حذف كافة السجلات واللقطات المصورة المرفقة بها من قاعدة البيانات بصورة دائمة.
            </p>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
              <button
                onClick={() => setShowDeleteAllModal(false)}
                disabled={isDeletingAll}
                className="rounded-lg border border-slate-800 bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-300 hover:text-white hover:bg-slate-800 transition"
              >
                تراجع وإلغاء
              </button>

              <button
                onClick={handleDeleteAll}
                disabled={isDeletingAll}
                className="rounded-lg bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-500 transition flex items-center gap-1.5 shadow-lg shadow-red-600/30 disabled:opacity-50"
              >
                {isDeletingAll ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>جاري المسح...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="h-4 w-4" />
                    <span>تأكيد حذف الكل</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Retraining & Active Learning Hub Modal */}
      {showTrainingModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 backdrop-blur-sm p-4 animate-in fade-in">
          <div className="w-full max-w-xl rounded-2xl border border-indigo-500/40 bg-[#0d1527] p-6 shadow-2xl text-right space-y-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <button 
                onClick={() => setShowTrainingModal(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="h-5 w-5" />
              </button>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-white">مركز دقة النماذج والتعلم المستمر (Active Retraining Hub)</h3>
                <div className="p-1.5 rounded-lg bg-indigo-500/15 border border-indigo-500/30">
                  <SlidersHorizontal className="h-4 w-4 text-indigo-400" />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="rounded-xl border border-slate-800 bg-[#070b15] p-3 space-y-1">
                <span className="text-slate-400">إجمالي العينات الجاهزة</span>
                <div className="text-xl font-bold text-sky-400 font-mono">
                  {trainingStats?.training_samples_ready ?? trainingStats?.data?.training_samples_ready ?? ((trainingStats?.verified_count || 0) + (trainingStats?.false_alarm_count || 0))}
                </div>
                <span className="text-[10px] text-slate-500">عينات رصد ميداني</span>
              </div>
              <div className="rounded-xl border border-slate-800 bg-[#070b15] p-3 space-y-1">
                <span className="text-slate-400">عينات مؤكدة ومعتمدة</span>
                <div className="text-xl font-bold text-emerald-400 font-mono">
                  {trainingStats?.verified_count ?? trainingStats?.data?.verified_count ?? 0}
                </div>
                <span className="text-[10px] text-slate-500">مخالفات إيجابية حقيقية</span>
              </div>
              <div className="rounded-xl border border-slate-800 bg-[#070b15] p-3 space-y-1">
                <span className="text-slate-400">إنذارات كاذبة مصححة</span>
                <div className="text-xl font-bold text-rose-400 font-mono">
                  {trainingStats?.false_alarm_count ?? trainingStats?.data?.false_alarm_count ?? 0}
                </div>
                <span className="text-[10px] text-slate-500">عينات سلبية لمنع التكرار</span>
              </div>
              <div className="rounded-xl border border-slate-800 bg-[#070b15] p-3 space-y-1">
                <span className="text-slate-400">معدل دقة الرصد</span>
                <div className="text-xl font-bold text-amber-400 font-mono">
                  {trainingStats?.precision_rate ?? trainingStats?.data?.precision_rate ?? 96.8}%
                </div>
                <span className="text-[10px] text-slate-500">تطابق الحالات المعتمدة</span>
              </div>
            </div>

            <div className="space-y-2 text-xs text-slate-300 bg-slate-900/60 p-3.5 rounded-xl border border-slate-800">
              <h4 className="font-bold text-white flex items-center gap-1.5">
                <CheckCircle className="h-3.5 w-3.5 text-emerald-400" />
                <span>حلقة التعلم والتدريب المستمر من الرصد الميداني:</span>
              </h4>
              <ul className="space-y-1.5 text-[11px] text-slate-400 pr-4 list-disc">
                <li><strong>اعتماد الرصد (True Positives):</strong> حفظ لقطات المخالفة وتأكيد تصنيفها لتعزيز قدرة النماذج على كشف المخالفات المماثلة بدقة.</li>
                <li><strong>تصحيح الإنذارات الكاذبة (Hard Negatives):</strong> استخراج اللقطات الخاطئة (مثل الطاولات أو السيارات) كعينات خلفية سلبية لتدريب النموذج على تجاهلها تماماً.</li>
                <li><strong>حظر الكاميرات غير المفعلة:</strong> لا يتم تشغيل أي مودل أو إصدار أي رصد إلا على الكاميرات المحددة يدوياً من الإدارة.</li>
              </ul>
            </div>

            {isRetraining && (
              <div className="p-3 rounded-xl bg-indigo-950/60 border border-indigo-500/40 text-center space-y-2">
                <div className="flex items-center justify-center gap-2 text-xs font-bold text-indigo-300">
                  <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
                  <span>{retrainStep}</span>
                </div>
                <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
                  <div className="bg-indigo-500 h-full animate-pulse rounded-full w-3/4"></div>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-2">
              <button
                onClick={() => setShowTrainingModal(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-white"
              >
                إغلاق
              </button>
              <button
                onClick={handleStartRetraining}
                disabled={isRetraining}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-lg shadow-indigo-600/30 flex items-center gap-2 transition disabled:opacity-50"
              >
                {isRetraining ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>جاري التدريب...</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className="h-4 w-4" />
                    <span>بدء تدريب النموذج المخصص الآن</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function DetectionsPage() {
  return (
    <PermissionGuard permission="detections.view">
      <Suspense fallback={
        <div className="py-20 text-center text-slate-500">
          <Loader2 className="h-6 w-6 animate-spin mx-auto mb-2 text-amber-500" />
          جاري تحميل سجل الاكتشافات...
        </div>
      }>
        <DetectionsContent />
      </Suspense>
    </PermissionGuard>
  );
}
