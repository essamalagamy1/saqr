// Smart Operation — Camera ROI (Region of Interest) Masking & Point-in-Polygon Filter
// Supports 1 normalized polygon per camera stored in camera.config.roi_polygon: [{ x: 0..1, y: 0..1 }, ...]

const sharp = require('sharp');

/**
 * Parse and validate camera.config.roi_polygon.
 * Returns a clean array of >= 3 normalized points [{ x, y }], or null if full-frame.
 */
function parseRoiPolygon(cam) {
  if (!cam || !cam.config) return null;
  let cfg = cam.config;
  if (typeof cfg === 'string') {
    try {
      cfg = JSON.parse(cfg);
    } catch {
      return null;
    }
  }
  if (!cfg || !Array.isArray(cfg.roi_polygon) || cfg.roi_polygon.length < 3) {
    return null;
  }

  const pts = [];
  for (const p of cfg.roi_polygon) {
    const x = Number(p?.x);
    const y = Number(p?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    pts.push({
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
    });
  }
  return pts.length >= 3 ? pts : null;
}

/**
 * Standard Ray-Casting Point-in-Polygon test on normalized [0..1] coordinates.
 */
function isPointInPolygon(px, py, polygon) {
  if (!polygon || polygon.length < 3) return true;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      ((yi > py) !== (yj > py)) &&
      (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Check if a pixel bounding box [x1, y1, x2, y2] has its center inside the normalized ROI polygon.
 */
function isBoxInsideRoi(box, frameWidth, frameHeight, polygon) {
  if (!polygon || polygon.length < 3) return true;
  if (!Array.isArray(box) || box.length < 4) return false;
  const fw = Math.max(1, frameWidth || 1280);
  const fh = Math.max(1, frameHeight || 720);
  const cx = ((box[0] + box[2]) / 2) / fw;
  const cy = ((box[1] + box[3]) / 2) / fh;
  return isPointInPolygon(cx, cy, polygon);
}

/**
 * Black out everything outside the ROI polygon on a copy of the JPEG frame
 * before feeding it into YOLO inference. Coordinates remain 1:1 with the original frame.
 */
async function applyRoiMaskToFrame(frameBuffer, polygon) {
  if (!polygon || polygon.length < 3) return frameBuffer;
  try {
    const meta = await sharp(frameBuffer).metadata();
    const w = meta.width || 1280;
    const h = meta.height || 720;

    const polyPath = polygon
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${(p.x * w).toFixed(1)} ${(p.y * h).toFixed(1)}`)
      .join(' ') + ' Z';

    // Outer rectangle clockwise + inner polygon hole using evenodd fill-rule
    const svgMask = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
        <path d="M 0 0 H ${w} V ${h} H 0 Z ${polyPath}" fill="#000000" fill-rule="evenodd"/>
      </svg>`
    );

    return await sharp(frameBuffer)
      .composite([{ input: svgMask, blend: 'over' }])
      .jpeg({ quality: 92 })
      .toBuffer();
  } catch (err) {
    console.warn('[ROI] Failed to apply SVG mask, falling back to post-filter only:', err.message);
    return frameBuffer;
  }
}

/**
 * Filter detections and persons strictly to those whose center falls inside the ROI polygon.
 */
function filterByRoi(items, frameWidth, frameHeight, polygon) {
  if (!polygon || polygon.length < 3 || !Array.isArray(items)) return items || [];
  return items.filter(item => isBoxInsideRoi(item?.box, frameWidth, frameHeight, polygon));
}

module.exports = {
  parseRoiPolygon,
  isPointInPolygon,
  isBoxInsideRoi,
  applyRoiMaskToFrame,
  filterByRoi,
};
