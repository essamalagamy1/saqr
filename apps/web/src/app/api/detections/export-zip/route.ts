import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { NextRequest, NextResponse } from 'next/server';
import { PYTHON_BIN, SAQR_ROOT, requireAuth } from '@/lib/training-server';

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
  confidence?: number;
  bounding_boxes?: any;
  snapshot_url?: string;
  metadata?: any;
  feedback_type?: string;
  camera_name?: string;
  branch_name?: string;
  detected_at?: string;
}

interface ExportBox {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  color: string;
}

function defaultBoxStyle(folder: FolderKey, confidence?: number): { label: string; color: string } {
  const pct = typeof confidence === 'number' && confidence > 0
    ? ` ${Math.round(confidence <= 1 ? confidence * 100 : confidence)}%`
    : '';
  if (folder === 'face_mask') return { label: `NO MASK${pct}`, color: '#ef4444' };
  if (folder === 'gloves') return { label: `BARE HAND${pct}`, color: '#f97316' };
  if (folder === 'phone') return { label: `PHONE${pct}`, color: '#a855f7' };
  return { label: `DETECTED${pct}`, color: '#38bdf8' };
}

function parseExportBoxes(rawBoxes: any, folder: FolderKey, confidence?: number): ExportBox[] {
  let parsed: any[] = [];
  try {
    parsed = typeof rawBoxes === 'string' ? JSON.parse(rawBoxes) : (Array.isArray(rawBoxes) ? rawBoxes : []);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return [];
  if (typeof parsed[0] === 'number' && parsed.length >= 4) {
    parsed = [parsed];
  }

  const def = defaultBoxStyle(folder, confidence);
  const out: ExportBox[] = [];

  for (const item of parsed) {
    if (typeof item === 'object' && item !== null && typeof item.x === 'number' && typeof item.width === 'number') {
      const x = Number(item.x);
      const y = Number(item.y ?? item.top ?? 0);
      const w = Number(item.width);
      const h = Number(item.height ?? item.h ?? 0);
      if (w <= 0 || h <= 0) continue;

      // Normalized 0..1 vs percentage 0..100 vs pixels (>100)
      let left = x;
      let top = y;
      let width = w;
      let height = h;
      if (x <= 1 && y <= 1 && w <= 1 && h <= 1) {
        left = x * 100;
        top = y * 100;
        width = w * 100;
        height = h * 100;
      } else if (x + w > 105 || y + h > 105) {
        const fw = (x + w <= 640 && y + h <= 360) ? 640 : (x + w <= 1280 && y + h <= 720 ? 1280 : 1920);
        const fh = (x + w <= 640 && y + h <= 360) ? 360 : (x + w <= 1280 && y + h <= 720 ? 720 : 1080);
        left = (x / fw) * 100;
        top = (y / fh) * 100;
        width = (w / fw) * 100;
        height = (h / fh) * 100;
      }

      const rawLabel = typeof item.label === 'string' && /^[\x20-\x7E]+$/.test(item.label.trim())
        ? item.label.trim()
        : def.label;
      out.push({
        x: Math.max(0, Math.min(100, left)),
        y: Math.max(0, Math.min(100, top)),
        width: Math.max(2, Math.min(100, width)),
        height: Math.max(2, Math.min(100, height)),
        label: rawLabel,
        color: typeof item.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(item.color) ? item.color : def.color,
      });
      continue;
    }

    const box = Array.isArray(item) ? item : (item && Array.isArray(item.box) ? item.box : null);
    if (box && box.length >= 4) {
      const [x1, y1, x2, y2] = box.map(Number);
      if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) continue;
      let left = 0, top = 0, width = 0, height = 0;
      if (x2 <= 1 && y2 <= 1) {
        left = x1 * 100;
        top = y1 * 100;
        width = (x2 - x1) * 100;
        height = (y2 - y1) * 100;
      } else {
        const fw = Number(item?.frame_width || item?.frameWidth) || (x2 <= 640 && y2 <= 360 ? 640 : (x2 <= 1280 && y2 <= 720 ? 1280 : 1920));
        const fh = Number(item?.frame_height || item?.frameHeight) || (x2 <= 640 && y2 <= 360 ? 360 : (x2 <= 1280 && y2 <= 720 ? 720 : 1080));
        left = (x1 / fw) * 100;
        top = (y1 / fh) * 100;
        width = ((x2 - x1) / fw) * 100;
        height = ((y2 - y1) / fh) * 100;
      }
      if (width <= 0.5 || height <= 0.5) continue;
      out.push({
        x: Math.max(0, Math.min(100, left)),
        y: Math.max(0, Math.min(100, top)),
        width: Math.max(2, Math.min(100 - left, width)),
        height: Math.max(2, Math.min(100 - top, height)),
        label: def.label,
        color: def.color,
      });
    }
  }

  return out.slice(0, 5);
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
  const annotated = searchParams.get('annotated') !== '0';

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

  const entries: Array<{ src: string; arc: string; boxes: ExportBox[] }> = [];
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
      boxes: annotated ? parseExportBoxes(row.bounding_boxes, folder, row.confidence) : [],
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
import io, json, os, sys, zipfile

manifest_path = sys.argv[1]
zip_path = sys.argv[2]

try:
    from PIL import Image, ImageDraw, ImageFont
    HAS_PIL = True
except Exception:
    HAS_PIL = False

def hex_to_rgb(h):
    h = (h or '#ef4444').lstrip('#')
    if len(h) != 6:
        return (239, 68, 68)
    return tuple(int(h[i:i+2], 16) for i in (0, 2, 4))

def load_font(size):
    for p in (
        '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
        '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
    ):
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()

def annotate_image(src_path, boxes):
    with Image.open(src_path) as im:
        img = im.convert('RGB')
        w, h = img.size
        draw = ImageDraw.Draw(img)
        stroke = max(2, min(6, int(round(min(w, h) / 220))))
        font_size = max(12, min(22, int(round(min(w, h) / 36))))
        font = load_font(font_size)
        for b in boxes:
            x1 = int(round((b['x'] / 100.0) * w))
            y1 = int(round((b['y'] / 100.0) * h))
            x2 = int(round(((b['x'] + b['width']) / 100.0) * w))
            y2 = int(round(((b['y'] + b['height']) / 100.0) * h))
            x1, y1 = max(0, x1), max(0, y1)
            x2, y2 = min(w - 1, max(x1 + 4, x2)), min(h - 1, max(y1 + 4, y2))
            rgb = hex_to_rgb(b.get('color'))
            try:
                draw.rounded_rectangle([(x1, y1), (x2, y2)], radius=max(4, stroke * 2), outline=rgb, width=stroke)
            except Exception:
                draw.rectangle([(x1, y1), (x2, y2)], outline=rgb, width=stroke)

            label = str(b.get('label') or '').strip()
            if label:
                tb = draw.textbbox((0, 0), label, font=font)
                tw = tb[2] - tb[0]
                th = tb[3] - tb[1]
                pad_x, pad_y = 8, 4
                dot_r = max(3, font_size // 4)
                pill_w = tw + pad_x * 2 + dot_r * 2 + 6
                pill_h = th + pad_y * 2
                py1 = y1 - pill_h - 4 if y1 - pill_h - 4 >= 0 else min(h - pill_h - 2, y2 + 4)
                px1 = min(max(2, x1), max(2, w - pill_w - 2))
                try:
                    draw.rounded_rectangle([(px1, py1), (px1 + pill_w, py1 + pill_h)], radius=6, fill=(11, 17, 32), outline=rgb, width=1)
                except Exception:
                    draw.rectangle([(px1, py1), (px1 + pill_w, py1 + pill_h)], fill=(11, 17, 32), outline=rgb, width=1)
                cx = px1 + pad_x + dot_r
                cy = py1 + pill_h // 2
                draw.ellipse([(cx - dot_r, cy - dot_r), (cx + dot_r, cy + dot_r)], fill=rgb)
                draw.text((cx + dot_r + 6, py1 + pad_y - 1), label, fill=(255, 255, 255), font=font)

        buf = io.BytesIO()
        ext = os.path.splitext(src_path)[1].lower()
        if ext == '.png':
            img.save(buf, format='PNG', optimize=True)
        elif ext == '.webp':
            img.save(buf, format='WEBP', quality=90)
        else:
            img.save(buf, format='JPEG', quality=90)
        return buf.getvalue()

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
        boxes = item.get('boxes') or []
        if HAS_PIL and boxes:
            try:
                raw_bytes = annotate_image(item['src'], boxes)
                zf.writestr(arc, raw_bytes)
                continue
            except Exception:
                pass
        zf.write(item['src'], arcname=arc)
`;

    const pyBin = fs.existsSync(PYTHON_BIN) ? PYTHON_BIN : 'python3';
    await execFileAsync(pyBin, ['-c', pyScript, manifestPath, zipPath], {
      timeout: 180000,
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
