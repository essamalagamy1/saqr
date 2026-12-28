// Saqr Edge Agent — Multi-Model AI Detection Engine (YOLO26 ONNX)
// Handles 3 Independent Models: Face Mask, Gloves & Bare Hand, and Mobile Phone.
// Zero Python runtime dependency — Blazing fast ONNX Runtime with DirectML/CPU support.

const path = require('path');
const fs = require('fs');
const os = require('os');

const MODEL_SPECS = {
  coco: {
    filename: 'coco_yolo26n.onnx',
    numClasses: 80,
    auxiliary: true,
    personClassId: 0,
    phoneClassId: 67,
    defaultConf: 0.20,
    phoneConf: 0.45
  },
  face_mask: {
    filename: 'face_mask.onnx',
    numClasses: 3,
    classes: ['with_mask', 'without_mask', 'mask_weared_incorrect'],
    statusMap: {
      with_mask: { status: 'COMPLIANT', label: 'كمامة مطابقة', isViolation: false, color: '#10b981' },
      without_mask: { status: 'NO_MASK', label: 'بدون كمامة', isViolation: true, color: '#ef4444' },
      mask_weared_incorrect: { status: 'INCORRECT_MASK', label: 'ارتداء غير صحيح', isViolation: true, color: '#f59e0b' }
    },
    defaultConf: 0.55
  },
  gloves: {
    filename: 'gloves.onnx',
    numClasses: 2,
    classes: ['gloves', 'bare_hand'],
    statusMap: {
      gloves: { status: 'GLOVES_COMPLIANT', label: 'قفازات', isViolation: false, color: '#10b981' },
      bare_hand: { status: 'BARE_HAND_VIOLATION', label: 'يد بدون قفازات', isViolation: true, color: '#ef4444' }
    },
    defaultConf: 0.45
  },
  phone: {
    filename: 'phone.onnx',
    numClasses: 1,
    classes: ['cell_phone'],
    statusMap: {
      cell_phone: { status: 'PHONE_DETECTED', label: 'استخدام هاتف', isViolation: true, color: '#a855f7' }
    },
    defaultConf: 0.65
  }
};

class AIEngine {
  constructor(options = {}) {
    this.confThreshold = options.confThreshold || 0.30;
    this.nmsThreshold = options.nmsThreshold || 0.45;
    this.inputSize = [640, 640];
    this.sessions = {}; // modelKey -> ort.InferenceSession
    this.sessionMtimes = {}; // modelKey -> file mtimeMs
    this.sessionPaths = {}; // modelKey -> resolved path
    this.manifest = null;
    this.manifestMtime = 0;
    this.ready = false;
  }

  _resolveModelPath(filename) {
    const folderMap = {
      'face_mask.onnx': 'face_mask',
      'gloves.onnx': 'gloves',
      'phone.onnx': 'phone_detection'
    };
    const cvDir = folderMap[filename] || filename.replace('.onnx', '');
    const candidates = [
      path.join(__dirname, '..', 'models', filename),
      path.join(process.resourcesPath || '', 'models', filename),
      path.join(process.resourcesPath || '', 'app.asar.unpacked', 'models', filename),
      path.join(process.cwd(), 'models', filename),
      path.join(__dirname, '..', '..', '..', 'computer-vision', cvDir, 'weights', 'best.onnx')
    ];

    for (const p of candidates) {
      if (p && fs.existsSync(p)) {
        return p;
      }
    }
    return null;
  }

  _loadManifest() {
    const manifestPath = path.join(__dirname, '..', 'models', 'studio_manifest.json');
    try {
      if (!fs.existsSync(manifestPath)) {
        this.manifest = null;
        this.manifestMtime = 0;
        return null;
      }
      const stat = fs.statSync(manifestPath);
      if (stat.mtimeMs !== this.manifestMtime) {
        this.manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        this.manifestMtime = stat.mtimeMs;
      }
    } catch {
      // Ignore malformed/in-flight manifest read
    }
    return this.manifest;
  }

  async _createSessionFromFile(ort, resolved, providers) {
    const modelBuffer = fs.readFileSync(resolved);
    const cpuCount = os.cpus().length || 4;
    const intraThreads = Math.max(2, Math.min(4, Math.floor(cpuCount / 2)));
    const sessionOpts = {
      executionProviders: providers,
      graphOptimizationLevel: 'all',
      intraOpNumThreads: intraThreads,
      interOpNumThreads: 1,
      enableMemPattern: true,
      enableMemReuse: true,
    };
    const cpuOpts = {
      ...sessionOpts,
      executionProviders: ['cpu'],
    };

    try {
      const session = await ort.InferenceSession.create(modelBuffer, sessionOpts);
      return { session, sizeBytes: modelBuffer.length };
    } catch {
      try {
        const session = await ort.InferenceSession.create(modelBuffer, cpuOpts);
        return { session, sizeBytes: modelBuffer.length };
      } catch {
        const session = await ort.InferenceSession.create(resolved, cpuOpts);
        return { session, sizeBytes: modelBuffer.length };
      }
    }
  }

  /**
   * Initializes ONNX runtime sessions for all models.
   * Leverages GPU (DirectML on Windows) when available, falling back to CPU.
   */
  async init() {
    if (this.ready) return;

    let ort;
    try {
      ort = require('onnxruntime-node');
    } catch (err) {
      console.warn('[AI] onnxruntime-node not available:', err.message);
      return;
    }

    const providers = process.platform === 'win32' ? ['dml', 'cpu'] : ['cpu'];
    this._loadManifest();

    for (const [key, spec] of Object.entries(MODEL_SPECS)) {
      const resolved = this._resolveModelPath(spec.filename);
      if (!resolved) {
        console.warn(`[AI] Model ${spec.filename} not found in paths. Skipping.`);
        continue;
      }

      try {
        const stat = fs.statSync(resolved);
        const { session, sizeBytes } = await this._createSessionFromFile(ort, resolved, providers);
        this.sessions[key] = session;
        this.sessionPaths[key] = resolved;
        this.sessionMtimes[key] = stat.mtimeMs;
        console.log(`[AI] 🚀 Loaded ${key} model from Buffer (${(sizeBytes / 1024 / 1024).toFixed(1)}MB)`);
      } catch (err) {
        console.error(`[AI] Failed to load ${key}:`, err.message);
      }
    }

    this.ready = Object.keys(this.sessions).length > 0;
  }

  /**
   * Checks model mtimes & studio_manifest.json and atomically hot-reloads any updated .onnx model.
   */
  async reloadIfUpdated() {
    if (!this.ready) return;
    let ort;
    try {
      ort = require('onnxruntime-node');
    } catch {
      return;
    }

    const providers = process.platform === 'win32' ? ['dml', 'cpu'] : ['cpu'];
    this._loadManifest();

    for (const [key, spec] of Object.entries(MODEL_SPECS)) {
      const resolved = this.sessionPaths[key] || this._resolveModelPath(spec.filename);
      if (!resolved || !fs.existsSync(resolved)) continue;
      try {
        const stat = fs.statSync(resolved);
        if (this.sessionMtimes[key] && stat.mtimeMs <= this.sessionMtimes[key]) {
          continue;
        }
        const prevSession = this.sessions[key];
        const { session, sizeBytes } = await this._createSessionFromFile(ort, resolved, providers);
        this.sessions[key] = session;
        this.sessionPaths[key] = resolved;
        this.sessionMtimes[key] = stat.mtimeMs;
        if (prevSession && typeof prevSession.release === 'function') {
          try { await prevSession.release(); } catch {}
        }
        console.log(`[AI] 🔄 Hot-reloaded updated ${key} model (${(sizeBytes / 1024 / 1024).toFixed(1)}MB)`);
      } catch (err) {
        console.warn(`[AI] Hot-reload failed for ${key}:`, err.message);
      }
    }
  }

  /**
   * Preprocess JPEG buffer into normalized [1, 3, 640, 640] CHW Float32Array tensor
   * using standard YOLO letterbox padding (fit: 'contain', background 114).
   */
  async preprocess(frameBuffer) {
    const sharp = require('sharp');
    const meta = await sharp(frameBuffer).metadata();
    const origW = meta.width || 640;
    const origH = meta.height || 480;

    // Standard YOLO Letterbox: preserve aspect ratio with gray 114 background padding
    const scale = 640.0 / Math.max(origW, origH);
    const newW = Math.round(origW * scale);
    const newH = Math.round(origH * scale);
    const padX = (640 - newW) / 2.0;
    const padY = (640 - newH) / 2.0;

    const rawRgb = await sharp(frameBuffer)
      .resize(640, 640, {
        fit: 'contain',
        background: { r: 114, g: 114, b: 114 }
      })
      .removeAlpha()
      .raw()
      .toBuffer();

    const channelSize = 640 * 640;
    const float32 = new Float32Array(3 * channelSize);

    for (let i = 0; i < channelSize; i++) {
      float32[0 * channelSize + i] = rawRgb[i * 3 + 0] / 255.0; // R
      float32[1 * channelSize + i] = rawRgb[i * 3 + 1] / 255.0; // G
      float32[2 * channelSize + i] = rawRgb[i * 3 + 2] / 255.0; // B
    }

    return {
      float32,
      rawRgb,
      origW,
      origH,
      scale,
      padX,
      padY
    };
  }

  /**
   * Chromatic Face & Mask Analyzer for Black Masks and Black Headwear.
   * Specifically tuned for food handling environments where workers wear black masks and hairnets.
   */
  _analyzeBlackMaskAndHeadwear(rawRgb, scale, padX, padY, box) {
    if (!rawRgb) return null;
    const [x1, y1, x2, y2] = box;

    const b640_x1 = Math.max(0, Math.min(639, Math.round(x1 * scale + padX)));
    const b640_y1 = Math.max(0, Math.min(639, Math.round(y1 * scale + padY)));
    const b640_x2 = Math.max(0, Math.min(639, Math.round(x2 * scale + padX)));
    const b640_y2 = Math.max(0, Math.min(639, Math.round(y2 * scale + padY)));

    const bw = b640_x2 - b640_x1;
    const bh = b640_y2 - b640_y1;
    if (bw < 6 || bh < 6) return null;

    // 1. Lower Face Region (Nose bridge, mouth, chin - where the mask sits)
    const lower_y1 = Math.round(b640_y1 + bh * 0.40);
    const lower_y2 = Math.min(639, Math.round(b640_y2));
    const lower_x1 = Math.max(0, Math.round(b640_x1 + bw * 0.10));
    const lower_x2 = Math.min(639, Math.round(b640_x2 - bw * 0.10));

    let lowerDark = 0;
    let lowerVeryDark = 0;
    let lowerTotal = 0;
    let lowerLumSum = 0;

    for (let y = lower_y1; y <= lower_y2; y++) {
      for (let x = lower_x1; x <= lower_x2; x++) {
        const idx = (y * 640 + x) * 3;
        const r = rawRgb[idx];
        const g = rawRgb[idx + 1];
        const b = rawRgb[idx + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        lowerLumSum += lum;
        lowerTotal++;
        if (lum < 80) {
          lowerDark++;
        }
        if (lum < 65) {
          lowerVeryDark++;
        }
      }
    }

    const lowerDarkRatio = lowerTotal > 0 ? (lowerDark / lowerTotal) : 0;
    const lowerVeryDarkRatio = lowerTotal > 0 ? (lowerVeryDark / lowerTotal) : 0;
    const lowerAvgLum = lowerTotal > 0 ? (lowerLumSum / lowerTotal) : 128;

    // 2. Head Top Region (Black Hairnet / Cap check)
    const head_y1 = Math.max(0, Math.round(b640_y1 - bh * 0.30));
    const head_y2 = Math.min(639, Math.round(b640_y1 + bh * 0.15));
    const head_x1 = Math.max(0, Math.round(b640_x1 + bw * 0.15));
    const head_x2 = Math.min(639, Math.round(b640_x2 - bw * 0.15));

    let headDark = 0;
    let headTotal = 0;

    for (let y = head_y1; y <= head_y2; y++) {
      for (let x = head_x1; x <= head_x2; x++) {
        const idx = (y * 640 + x) * 3;
        const r = rawRgb[idx];
        const g = rawRgb[idx + 1];
        const b = rawRgb[idx + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        headTotal++;
        if (lum < 110) {
          headDark++;
        }
      }
    }

    const headDarkRatio = headTotal > 0 ? (headDark / headTotal) : 0;

    // 3. Torso / Uniform Region (Black T-Shirt - Official Staff Uniform)
    const torso_y1 = Math.min(639, Math.round(b640_y2 + bh * 0.20));
    const torso_y2 = Math.min(639, Math.round(b640_y2 + bh * 2.50));
    const torso_x1 = Math.max(0, Math.round(b640_x1 - bw * 0.80));
    const torso_x2 = Math.min(639, Math.round(b640_x2 + bw * 0.80));

    let torsoDark = 0;
    let torsoTotal = 0;
    let torsoLumSum = 0;

    for (let y = torso_y1; y <= torso_y2; y++) {
      for (let x = torso_x1; x <= torso_x2; x++) {
        const idx = (y * 640 + x) * 3;
        const r = rawRgb[idx];
        const g = rawRgb[idx + 1];
        const b = rawRgb[idx + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        torsoLumSum += lum;
        torsoTotal++;
        if (lum < 75) {
          torsoDark++;
        }
      }
    }

    const torsoDarkRatio = torsoTotal > 0 ? (torsoDark / torsoTotal) : 0;
    const torsoAvgLum = torsoTotal > 0 ? (torsoLumSum / torsoTotal) : 128;

    const hasBlackHeadCover = headDarkRatio >= 0.30;
    const hasBlackTshirt = torsoDarkRatio >= 0.38 || torsoAvgLum < 68;
    const hasBlackMask =
      lowerAvgLum < 74 ||
      (lowerDarkRatio >= 0.35 && lowerAvgLum < 88) ||
      (hasBlackTshirt && lowerDarkRatio >= 0.28 && lowerVeryDarkRatio >= 0.18);

    return {
      lowerDarkRatio,
      lowerVeryDarkRatio,
      lowerAvgLum,
      headDarkRatio,
      torsoDarkRatio,
      torsoAvgLum,
      hasBlackMask,
      hasBlackHeadCover,
      hasBlackTshirt,
      isOfficialStaff: hasBlackTshirt
    };
  }

  /**
   * Checks for skin-tone pixels inside a bounding box region.
   * Used to verify that a face_mask detection is on an actual human face, not a food tray or surface.
   * Returns { hasSkin: bool, skinRatio: float }
   */
  _checkSkinPresence(rawRgb, scale, padX, padY, box) {
    if (!rawRgb) return { hasSkin: false, skinRatio: 0 };
    const [x1, y1, x2, y2] = box;

    const gx1 = Math.max(0, Math.min(639, Math.round(x1 * scale + padX)));
    const gy1 = Math.max(0, Math.min(639, Math.round(y1 * scale + padY)));
    const gx2 = Math.max(0, Math.min(639, Math.round(x2 * scale + padX)));
    const gy2 = Math.max(0, Math.min(639, Math.round(y2 * scale + padY)));

    if ((gx2 - gx1) < 4 || (gy2 - gy1) < 4) return { hasSkin: false, skinRatio: 0 };

    let total = 0;
    let skinPx = 0;

    for (let y = gy1; y <= gy2; y++) {
      for (let x = gx1; x <= gx2; x++) {
        const idx = (y * 640 + x) * 3;
        const r = rawRgb[idx];
        const g = rawRgb[idx + 1];
        const b = rawRgb[idx + 2];
        total++;
        // Skin tone heuristic: warm, R > G > B, not too dark, not too bright, not gray
        if (r > 60 && g > 35 && b > 15 && r > g && r > b && (r - b) > 15 && r < 240 && (r - g) < 90) {
          skinPx++;
        }
      }
    }

    const skinRatio = total > 0 ? (skinPx / total) : 0;
    return { hasSkin: skinRatio >= 0.07, skinRatio };
  }

  /**
   * Chromatic Glove vs Bare-Skin Analyzer using the eroded inner 60% hand core.
   * Detects blue/teal, black, and white/translucent disposable gloves while isolating warm human skin.
   */
  _analyzeGloveColor(rawRgb, scale, padX, padY, box) {
    if (!rawRgb) return null;
    const [x1, y1, x2, y2] = box;
    const origBw = x2 - x1;
    const origBh = y2 - y1;
    const insetX = origBw >= 14 ? origBw * 0.20 : 0;
    const insetY = origBh >= 14 ? origBh * 0.20 : 0;

    const gx1 = Math.max(0, Math.min(639, Math.round((x1 + insetX) * scale + padX)));
    const gy1 = Math.max(0, Math.min(639, Math.round((y1 + insetY) * scale + padY)));
    const gx2 = Math.max(0, Math.min(639, Math.round((x2 - insetX) * scale + padX)));
    const gy2 = Math.max(0, Math.min(639, Math.round((y2 - insetY) * scale + padY)));

    const bw = gx2 - gx1;
    const bh = gy2 - gy1;
    if (bw < 3 || bh < 3) return null;

    let total = 0;
    let blueGlovePx = 0;
    let blackGlovePx = 0;
    let whiteGlovePx = 0;
    let skinPx = 0;

    for (let y = gy1; y <= gy2; y++) {
      for (let x = gx1; x <= gx2; x++) {
        const idx = (y * 640 + x) * 3;
        const r = rawRgb[idx];
        const g = rawRgb[idx + 1];
        const b = rawRgb[idx + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        total++;

        // Disposable blue/cyan/teal, black, or white/translucent latex-poly gloves
        if (b > 65 && (b - r) > 16 && b >= g - 12) {
          blueGlovePx++;
        } else if (lum < 52 && chroma < 22) {
          blackGlovePx++;
        } else if ((lum >= 112 && chroma <= 20) || (lum >= 145 && chroma <= 28 && (r - b) <= 20)) {
          whiteGlovePx++;
        } else if (r > 82 && g > 45 && b > 25 && (r - b) >= 18 && (r - g) >= 7 && chroma >= 20) {
          skinPx++;
        }
      }
    }

    if (total === 0) return null;
    const blueRatio = blueGlovePx / total;
    const blackRatio = blackGlovePx / total;
    const whiteRatio = whiteGlovePx / total;
    const skinRatio = skinPx / total;
    const hasWhiteGloves = whiteRatio >= 0.36 && whiteRatio > skinRatio * 1.4;

    return {
      blueRatio,
      blackRatio,
      whiteRatio,
      skinRatio,
      hasWhiteGloves,
      hasDisposableGloves: blueRatio >= 0.20 || blackRatio >= 0.48 || hasWhiteGloves
    };
  }

  /**
   * Non-Maximum Suppression (NMS) for candidate bounding boxes.
   * Supports optional spatial center-distance suppression to eliminate adjacent duplicates.
   */
  _applyNms(boxes, iouThreshold = 0.45, minCenterDist = 0) {
    if (boxes.length <= 1) return boxes;
    boxes.sort((a, b) => b.score - a.score);

    const kept = [];
    const suppressed = new Uint8Array(boxes.length);

    for (let i = 0; i < boxes.length; i++) {
      if (suppressed[i]) continue;
      const b1 = boxes[i];
      kept.push(b1);

      const [x1A, y1A, x2A, y2A] = b1.box;
      const areaA = (x2A - x1A) * (y2A - y1A);
      const cxA = (x1A + x2A) / 2;
      const cyA = (y1A + y2A) / 2;

      for (let j = i + 1; j < boxes.length; j++) {
        if (suppressed[j]) continue;
        const b2 = boxes[j];
        const [x1B, y1B, x2B, y2B] = b2.box;

        if (minCenterDist > 0) {
          const cxB = (x1B + x2B) / 2;
          const cyB = (y1B + y2B) / 2;
          if (Math.hypot(cxA - cxB, cyA - cyB) < minCenterDist) {
            suppressed[j] = 1;
            continue;
          }
        }

        const areaB = (x2B - x1B) * (y2B - y1B);
        const interX1 = Math.max(x1A, x1B);
        const interY1 = Math.max(y1A, y1B);
        const interX2 = Math.min(x2A, x2B);
        const interY2 = Math.min(y2A, y2B);

        const interW = Math.max(0, interX2 - interX1);
        const interH = Math.max(0, interY2 - interY1);
        const interArea = interW * interH;
        const unionArea = areaA + areaB - interArea;

        const iou = unionArea > 0 ? interArea / unionArea : 0;
        if (iou > iouThreshold) {
          suppressed[j] = 1;
        }
      }
    }
    return kept;
  }

  /**
   * Verifies that a detection box belongs to an actual detected person in the frame.
   * mode: 'face' (upper/head ROI: top 42% of person box),
   *       'hand' (mid-body/hand ROI: 14%..78% of person height),
   *       'phone' (ear/chest/hand ROI: 14%..72% of person height, excludes crown & shoes).
   */
  _isInsidePersonRegion(box, persons, mode = 'any') {
    if (!persons || persons.length === 0) return false;
    const [x1, y1, x2, y2] = box;
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;

    return persons.some(p => {
      const [px1, py1, px2, py2] = p.box;
      const pw = px2 - px1;
      const ph = py2 - py1;
      if (pw <= 0 || ph <= 0) return false;

      if (mode === 'face') {
        // Head/face sits in the central horizontal band (excludes outstretched arms/hands at box edges)
        // and in the top 36% of the person bounding box.
        const horizMargin = pw * 0.15;
        const topMargin = ph * 0.08;
        return (
          cx >= (px1 + horizMargin) &&
          cx <= (px2 - horizMargin) &&
          cy >= (py1 - topMargin) &&
          cy <= (py1 + ph * 0.36)
        );
      }

      const marginX = pw * 0.12;
      const maxRelY = mode === 'phone' ? 0.72 : 0.78;
      return (
        cx >= (px1 - marginX) &&
        cx <= (px2 + marginX) &&
        cy >= (py1 + ph * 0.14) &&
        cy <= (py1 + ph * maxRelY)
      );
    });
  }

  /**
   * Extracts COCO persons (class 0) and optionally cell phones (class 67)
   * from yolo26n.onnx output tensor [1, 84, 8400].
   */
  _extractCocoPersonsAndPhones(data, origW, origH, scale, padX, padY, detectPhone) {
    const spec = MODEL_SPECS.coco;
    const personMinConf = spec.defaultConf;
    const phoneMinConf = spec.phoneConf;
    const personCands = [];
    const phoneCands = [];

    for (let i = 0; i < 8400; i++) {
      const pScore = data[(4 + spec.personClassId) * 8400 + i];
      const phScore = detectPhone ? data[(4 + spec.phoneClassId) * 8400 + i] : 0;

      if (pScore < personMinConf && phScore < phoneMinConf) continue;

      const cx = (data[0 * 8400 + i] - padX) / scale;
      const cy = (data[1 * 8400 + i] - padY) / scale;
      const w = data[2 * 8400 + i] / scale;
      const h = data[3 * 8400 + i] / scale;

      const x1 = Math.max(0, Math.min(origW, Math.round(cx - w / 2)));
      const y1 = Math.max(0, Math.min(origH, Math.round(cy - h / 2)));
      const x2 = Math.max(0, Math.min(origW, Math.round(cx + w / 2)));
      const y2 = Math.max(0, Math.min(origH, Math.round(cy + h / 2)));
      const bw = x2 - x1;
      const bh = y2 - y1;
      if (bw < 8 || bh < 8) continue;

      if (pScore >= personMinConf && bw >= 24 && bh >= 40) {
        personCands.push({ score: parseFloat(pScore.toFixed(3)), box: [x1, y1, x2, y2] });
      }

      if (detectPhone && phScore >= phoneMinConf) {
        const areaRatio = (bw * bh) / (origW * origH);
        const wRatio = bw / origW;
        const hRatio = bh / origH;
        if (bw >= 12 && bh >= 12 && bw <= 90 && bh <= 90 && areaRatio <= 0.03 && wRatio <= 0.14 && hRatio <= 0.18) {
          const phoneMeta = MODEL_SPECS.phone.statusMap.cell_phone;
          phoneCands.push({
            model: 'phone',
            rawClass: 'cell_phone',
            label: phoneMeta.label,
            status: phoneMeta.status,
            isViolation: phoneMeta.isViolation,
            color: phoneMeta.color,
            score: parseFloat(phScore.toFixed(3)),
            box: [x1, y1, x2, y2]
          });
        }
      }
    }

    const persons = this._applyNms(personCands, 0.45);
    const phones = this._applyNms(phoneCands, 0.40).filter(ph =>
      this._isInsidePersonRegion(ph.box, persons, 'phone')
    );

    return { persons, phones };
  }

  /**
   * Decodes raw YOLO [1, 4+C, 8400] output into verified detection candidates,
   * optionally mapping from a cropped ROI back to full-frame coordinates.
   */
  _decodeDomainCandidates({ modelKey, data, origW, origH, scale, padX, padY, rawRgb, confLimit, rawMode, offsetX = 0, offsetY = 0, fullW = null, fullH = null }) {
    const spec = MODEL_SPECS[modelKey];
    const numClasses = spec.numClasses;
    const frameW = fullW || origW;
    const frameH = fullH || origH;
    const candidates = [];

    for (let i = 0; i < 8400; i++) {
      let maxScore = 0;
      let bestCls = 0;

      for (let c = 0; c < numClasses; c++) {
        const score = data[(4 + c) * 8400 + i];
        if (score > maxScore) {
          maxScore = score;
          bestCls = c;
        }
      }

      if (maxScore < confLimit) continue;

      const cx = data[0 * 8400 + i];
      const cy = data[1 * 8400 + i];
      const w = data[2 * 8400 + i];
      const h = data[3 * 8400 + i];

      // Un-letterbox into crop space, then translate back to full-frame space
      const localCx = (cx - padX) / scale;
      const localCy = (cy - padY) / scale;
      const boxW = w / scale;
      const boxH = h / scale;

      const lx1 = Math.max(0, Math.min(origW, Math.round(localCx - boxW / 2)));
      const ly1 = Math.max(0, Math.min(origH, Math.round(localCy - boxH / 2)));
      const lx2 = Math.max(0, Math.min(origW, Math.round(localCx + boxW / 2)));
      const ly2 = Math.max(0, Math.min(origH, Math.round(localCy + boxH / 2)));

      const x1 = Math.max(0, Math.min(frameW, lx1 + offsetX));
      const y1 = Math.max(0, Math.min(frameH, ly1 + offsetY));
      const x2 = Math.max(0, Math.min(frameW, lx2 + offsetX));
      const y2 = Math.max(0, Math.min(frameH, ly2 + offsetY));

      const bw = x2 - x1;
      const bh = y2 - y1;
      if (bw <= 8 || bh <= 8) continue;

      const areaRatio = (bw * bh) / (frameW * frameH);
      const wRatio = bw / frameW;
      const hRatio = bh / frameH;

      if (!rawMode) {
        if (modelKey === 'phone') {
          const phoneAspect = bw / bh;
          if (areaRatio > 0.018 || wRatio > 0.12 || hRatio > 0.16 || bw > 70 || bh > 75 || phoneAspect > 2.0) {
            continue;
          }
        }
        if (modelKey === 'face_mask') {
          if (areaRatio > 0.20 || wRatio > 0.35 || hRatio > 0.40 || bw < 15 || bh < 15) {
            continue;
          }
          const faceAspect = bw / bh;
          if (faceAspect > 2.2 || faceAspect < 0.3) continue;
        }
        if (modelKey === 'gloves') {
          if (areaRatio > 0.025 || wRatio > 0.14 || hRatio > 0.22 || bw > 85 || bh > 85) {
            continue;
          }
        }
      }

      let rawClass = spec.classes[bestCls];
      let classId = bestCls;
      let meta = spec.statusMap[rawClass] || { status: rawClass, label: rawClass, isViolation: false, color: '#3b82f6' };
      let score = parseFloat(maxScore.toFixed(3));

      if (!rawMode) {
        if (modelKey === 'face_mask') {
          if (rawClass === 'without_mask' || rawClass === 'mask_weared_incorrect') {
            // Reject low-confidence detections (e.g., back-of-head / neck skin) and overly wide flat neck shapes
            if (score < 0.60) continue;
            if ((bw / bh) > 1.22 && score < 0.75) continue;
          }

          const skinCheck = this._checkSkinPresence(rawRgb, scale, padX, padY, [lx1, ly1, lx2, ly2]);
          if ((rawClass === 'without_mask' || rawClass === 'mask_weared_incorrect') && !skinCheck.hasSkin) {
            continue;
          }

          const uniform = this._analyzeBlackMaskAndHeadwear(rawRgb, scale, padX, padY, [lx1, ly1, lx2, ly2]);
          // Only bypass black-mask verification when the face box is overwhelmingly exposed skin
          const overwhelminglyExposedSkin = rawClass === 'without_mask' && skinCheck.skinRatio >= 0.62 && (!uniform || uniform.lowerDarkRatio < 0.25);
          if (uniform && !overwhelminglyExposedSkin) {
            if (uniform.hasBlackMask) {
              rawClass = 'with_mask';
              classId = 0;
              let label = 'كمامة صحيحة';
              if (uniform.hasBlackTshirt && uniform.hasBlackHeadCover) {
                label = 'طاقم مطابق';
              } else if (uniform.hasBlackTshirt) {
                label = 'عامل بزي رسمي + كمامة';
              } else if (uniform.hasBlackHeadCover) {
                label = 'كمامة + غطاء رأس';
              }
              meta = { status: 'COMPLIANT', label, isViolation: false, color: '#10b981' };
              score = Math.max(score, 0.94);
            } else if (rawClass === 'without_mask') {
              if (!skinCheck.hasSkin) continue;
              meta = { ...spec.statusMap['without_mask'], label: 'بدون كمامة' };
            }
          }
        }

        if (modelKey === 'gloves') {
          const gloveCheck = this._analyzeGloveColor(rawRgb, scale, padX, padY, [lx1, ly1, lx2, ly2]);
          if (rawClass === 'bare_hand') {
            const strongBlueOrBlack = gloveCheck && (gloveCheck.blueRatio >= 0.25 || gloveCheck.blackRatio >= 0.48);
            const uncertainWhiteGlove = gloveCheck && gloveCheck.hasWhiteGloves && score < 0.62;
            if (strongBlueOrBlack || uncertainWhiteGlove) {
              rawClass = 'gloves';
              classId = 0;
              meta = {
                ...spec.statusMap['gloves'],
                label: uncertainWhiteGlove ? 'قفازات بيضاء' : 'قفازات'
              };
            } else if (score < 0.34 || (score < 0.65 && gloveCheck && gloveCheck.skinRatio < 0.14)) {
              continue;
            } else {
              meta = { ...spec.statusMap['bare_hand'], label: 'يد بدون قفازات' };
            }
          } else if (rawClass === 'gloves' && gloveCheck && gloveCheck.hasWhiteGloves) {
            meta = { ...spec.statusMap['gloves'], label: 'قفازات بيضاء' };
          }
        }
      }

      const isCropped = offsetX > 0 || offsetY > 0 || (fullW && origW < fullW) || (fullH && origH < fullH);
      candidates.push({
        model: modelKey,
        classId,
        rawClass,
        label: meta.label,
        status: meta.status,
        isViolation: meta.isViolation,
        color: meta.color,
        score,
        box: [x1, y1, x2, y2],
        inputCrop: isCropped ? { left: offsetX, top: offsetY, width: origW, height: origH } : null
      });
    }

    return candidates;
  }

  /**
   * Run inference on a frame with the active models assigned to this camera.
   * activeModels: string[] e.g. ['face_mask', 'gloves', 'phone']
   * options: { rawMode?: boolean, confThreshold?: number }
   */
  async detect(frameBuffer, activeModels = ['face_mask', 'gloves', 'phone'], options = {}) {
    if (!this.ready) {
      await this.init();
    }
    const rawMode = Boolean(options.rawMode);
    if (!frameBuffer || (!rawMode && frameBuffer.length < 5000)) {
      return { detections: [], persons: [], frameWidth: 1280, frameHeight: 720 };
    }

    this._loadManifest();
    const { float32, rawRgb, origW, origH, scale, padX, padY } = await this.preprocess(frameBuffer);
    const ort = require('onnxruntime-node');
    const tensor = new ort.Tensor('float32', float32, [1, 3, 640, 640]);

    const phoneCustomActive = Boolean(this.manifest?.models?.phone?.studioTrained && this.sessions.phone);
    const hasCoco = Boolean(this.sessions.coco);
    const wantsPhone = activeModels.includes('phone');
    const useCocoForPhone = !rawMode && wantsPhone && hasCoco;

    const modelsToRun = activeModels.filter(m => Boolean(this.sessions[m]));

    if (!hasCoco && modelsToRun.length === 0) {
      return { detections: [], persons: [], frameWidth: origW, frameHeight: origH };
    }

    let cocoPersons = null;
    const allDetections = [];
    const candidatesByModel = {};
    const confByModel = {};

    // Step 1: In production mode, run COCO person (+ auxiliary cell_phone) detector first
    if (!rawMode && hasCoco) {
      try {
        const out = await this.sessions.coco.run({ images: tensor });
        const data = out.output0 ? out.output0.data : out[Object.keys(out)[0]].data;
        const { persons, phones } = this._extractCocoPersonsAndPhones(
          data, origW, origH, scale, padX, padY, useCocoForPhone
        );
        cocoPersons = persons;
        if (useCocoForPhone && phones.length > 0) {
          candidatesByModel.phone = [...phones];
        }
        if (cocoPersons.length === 0) {
          return { detections: [], persons: [], frameWidth: origW, frameHeight: origH };
        }
      } catch (err) {
        console.warn('[AI] Inference error on coco:', err.message);
      }
    }

    // Step 2: Run active custom domain models sequentially on full frame
    for (const modelKey of modelsToRun) {
      const session = this.sessions[modelKey];
      const spec = MODEL_SPECS[modelKey];
      let confLimit = options.confThreshold ?? spec.defaultConf ?? this.confThreshold;
      if (!rawMode && modelKey === 'gloves' && options.confThreshold === undefined) {
        confLimit = 0.30; // Catch low-confidence translucent white gloves for chromatic verification
      }
      if (!rawMode && modelKey === 'phone' && phoneCustomActive) {
        confLimit = this.manifest?.models?.phone?.conf ?? 0.30;
      }
      confByModel[modelKey] = confLimit;

      try {
        const out = await session.run({ images: tensor });
        const data = out.output0 ? out.output0.data : out[Object.keys(out)[0]].data;

        const fullCands = this._decodeDomainCandidates({
          modelKey, data, origW, origH, scale, padX, padY, rawRgb, confLimit, rawMode
        });
        candidatesByModel[modelKey] = [...(candidatesByModel[modelKey] || []), ...fullCands];
      } catch (err) {
        console.warn(`[AI] Inference error on ${modelKey}:`, err.message);
        candidatesByModel[modelKey] = candidatesByModel[modelKey] || [];
      }
    }

    // Step 3: Shared Person-ROI zoomed rescue for face_mask, gloves, and phone on CCTV frames
    if (!rawMode && cocoPersons && cocoPersons.length > 0 && modelsToRun.length > 0) {
      const sharp = require('sharp');
      const targetPersons = [...cocoPersons]
        .filter(p => (p.box[2] - p.box[0]) >= 20 && (p.box[3] - p.box[1]) >= 35)
        .sort((a, b) => ((b.box[2] - b.box[0]) * (b.box[3] - b.box[1])) - ((a.box[2] - a.box[0]) * (a.box[3] - a.box[1])))
        .slice(0, 3);

      for (const p of targetPersons) {
        const missingModels = modelsToRun.filter(modelKey => {
          const mode = modelKey === 'face_mask' ? 'face' : (modelKey === 'gloves' ? 'hand' : 'phone');
          return !(candidatesByModel[modelKey] || []).some(c => this._isInsidePersonRegion(c.box, [p], mode));
        });
        if (missingModels.length === 0) continue;

        try {
          const [px1, py1, px2, py2] = p.box;
          const pw = px2 - px1;
          const ph = py2 - py1;
          const pcx = (px1 + px2) / 2;
          const side = Math.max(160, Math.round(Math.max(pw * 1.75, ph * 0.92)));
          const cx1 = Math.max(0, Math.min(origW - side, Math.round(pcx - side / 2)));
          const cy1 = Math.max(0, Math.round(py1 - side * 0.10));
          const cx2 = Math.min(origW, cx1 + side);
          const cy2 = Math.min(origH, cy1 + side);
          const cw = cx2 - cx1;
          const ch = cy2 - cy1;
          if (cw < 40 || ch < 40) continue;

          const cScale = 640.0 / Math.max(cw, ch);
          const cNewW = Math.round(cw * cScale);
          const cNewH = Math.round(ch * cScale);
          const cPadX = (640 - cNewW) / 2.0;
          const cPadY = (640 - cNewH) / 2.0;
          const cropRaw = await sharp(frameBuffer)
            .extract({ left: cx1, top: cy1, width: cw, height: ch })
            .resize(640, 640, { fit: 'contain', background: { r: 114, g: 114, b: 114 } })
            .removeAlpha()
            .raw()
            .toBuffer();

          const chSize = 640 * 640;
          const cFloat32 = new Float32Array(3 * chSize);
          for (let i = 0; i < chSize; i++) {
            cFloat32[0 * chSize + i] = cropRaw[i * 3 + 0] / 255.0;
            cFloat32[1 * chSize + i] = cropRaw[i * 3 + 1] / 255.0;
            cFloat32[2 * chSize + i] = cropRaw[i * 3 + 2] / 255.0;
          }
          const cropTensor = new ort.Tensor('float32', cFloat32, [1, 3, 640, 640]);

          for (const modelKey of missingModels) {
            try {
              const cropOut = await this.sessions[modelKey].run({ images: cropTensor });
              const cropData = cropOut.output0 ? cropOut.output0.data : cropOut[Object.keys(cropOut)[0]].data;
              const roiConf = Math.min(confByModel[modelKey], modelKey === 'phone' ? 0.55 : 0.35);
              const cropCands = this._decodeDomainCandidates({
                modelKey,
                data: cropData,
                origW: cw,
                origH: ch,
                scale: cScale,
                padX: cPadX,
                padY: cPadY,
                rawRgb: cropRaw,
                confLimit: roiConf,
                rawMode: false,
                offsetX: cx1,
                offsetY: cy1,
                fullW: origW,
                fullH: origH
              });
              candidatesByModel[modelKey].push(...cropCands);
            } catch (err) {
              console.warn(`[AI] ROI inference error on ${modelKey}:`, err.message);
            }
          }
        } catch (cropErr) {
          console.warn('[AI] ROI crop error:', cropErr.message);
        }
      }
    }

    // Ensure any COCO-only phone detections are still included even if phone.onnx session failed to load
    const mergedModels = new Set(modelsToRun);
    if (candidatesByModel.phone && !mergedModels.has('phone')) {
      mergedModels.add('phone');
    }

    for (const modelKey of mergedModels) {
      const candidates = candidatesByModel[modelKey] || [];
      const nmsIou = (!rawMode && modelKey === 'gloves') ? 0.15 : this.nmsThreshold;
      const minCenterDist = (!rawMode && modelKey === 'gloves') ? 70 : 0;
      const filtered = this._applyNms(candidates, nmsIou, minCenterDist);
      allDetections.push(...filtered);
    }

    // Person-anchored spatial gating in production mode
    const verifiedDetections = (rawMode || cocoPersons === null)
      ? allDetections
      : allDetections.filter(d => {
          if (!d.isViolation) return true;
          if (d.model === 'face_mask') return this._isInsidePersonRegion(d.box, cocoPersons, 'face');
          if (d.model === 'gloves') return this._isInsidePersonRegion(d.box, cocoPersons, 'hand');
          if (d.model === 'phone') return this._isInsidePersonRegion(d.box, cocoPersons, 'phone');
          return true;
        });

    return {
      detections: verifiedDetections,
      persons: cocoPersons || [],
      frameWidth: origW,
      frameHeight: origH
    };
  }
}

module.exports = AIEngine;
