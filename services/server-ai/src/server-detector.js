// Saqr Server-Side AI Detection Service (Primary Server AI)
// Uses unified DetectionPipeline with ByteTrack & Priority Arbitration.
// Processes live frames relayed by the thin Windows Edge Agent or direct DVR streams.

const AIEngine = require('./ai-engine');
const DetectionPipeline = require('./detection-pipeline');
const { parseRoiPolygon, applyRoiMaskToFrame, filterByRoi } = require('./roi-filter');
const http = require('http');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const API_BASE = process.env.API_BASE || 'http://localhost:8080/api/v1';
const WEB_BASE = process.env.WEB_BASE || 'http://127.0.0.1:3000';
const TRAINING_LOCK_PATH = path.resolve(__dirname, '..', '..', '..', 'storage', 'training_studio', 'active.lock');

function parseActiveModels(cam) {
  if (Array.isArray(cam.activeModels)) {
    return cam.activeModels;
  }
  if (cam.config) {
    try {
      const cfg = typeof cam.config === 'string' ? JSON.parse(cam.config) : cam.config;
      if (Array.isArray(cfg.activeModels)) {
        return cfg.activeModels;
      }
      if (Array.isArray(cfg.enabled_services)) {
        const mapped = [];
        if (cfg.enabled_services.includes('kitchen_ppe') || cfg.enabled_services.includes('face_mask')) mapped.push('face_mask');
        if (cfg.enabled_services.includes('gloves')) mapped.push('gloves');
        if (cfg.enabled_services.includes('phone_usage') || cfg.enabled_services.includes('phone')) mapped.push('phone');
        return mapped;
      }
    } catch {}
  }
  return [];
}

async function isCorruptedGrayFrame(buffer) {
  if (!buffer || buffer.length < 6000) return true;
  try {
    const stats = await sharp(buffer).stats();
    const channels = stats.channels;
    if (!channels || channels.length < 3) return false;
    return channels.every(c => Math.abs(c.mean - 128) < 12 && c.stdev < 9.0);
  } catch {
    return false;
  }
}

class ServerDetector {
  constructor() {
    this.ai = new AIEngine({
      confThreshold: 0.30,
      nmsThreshold: 0.45,
    });
    this.pipeline = new DetectionPipeline();
    this.token = null;
    this.running = false;
    this.isLoopRunning = false;
    this.sweepCount = 0;
    this.lastProcessedFrame = new Map(); // cameraId -> { tsHeader, wallTime }
  }

  async login() {
    try {
      const email = process.env.SAQR_API_EMAIL || 'fitforless@rased.com';
      const password = process.env.SAQR_API_PASSWORD || 'password123';
      const res = await fetch(`${API_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      const data = await res.json();
      this.token = data.data?.tokens?.access_token || '';
      console.log('[SERVER-AI] Logged in successfully. Token length:', this.token.length);
    } catch (e) {
      console.error('[SERVER-AI] Login failed:', e.message);
    }
  }

  async fetchFrame(cam) {
    const camId = typeof cam === 'string' ? cam : cam.id;
    const ip = typeof cam === 'object' ? (cam.dvr_ip || '') : '';
    const ch = typeof cam === 'object' ? (cam.dvr_channel || '') : '';
    const url = `${WEB_BASE}/api/cameras/${camId}/frame?ip=${encodeURIComponent(ip)}&ch=${encodeURIComponent(ch)}`;

    return new Promise((resolve) => {
      const req = http.get(url, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return resolve(null);
        }
        const contentType = res.headers['content-type'] || '';
        if (!contentType.includes('image/jpeg')) {
          res.resume();
          return resolve(null);
        }

        const frameTimestamp = res.headers['x-frame-timestamp'] || '';
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ buffer: Buffer.concat(chunks), frameTimestamp }));
      });
      req.setTimeout(3500, () => {
        req.destroy();
        resolve(null);
      });
      req.on('error', () => resolve(null));
    });
  }

  async buildModelInputBuffer(inferenceBuffer, inputCrop) {
    try {
      let pipeline = sharp(inferenceBuffer);
      if (inputCrop && inputCrop.width >= 16 && inputCrop.height >= 16) {
        const meta = await sharp(inferenceBuffer).metadata();
        const mw = meta.width || 1280;
        const mh = meta.height || 720;
        const left = Math.max(0, Math.min(mw - 16, Math.round(inputCrop.left || 0)));
        const top = Math.max(0, Math.min(mh - 16, Math.round(inputCrop.top || 0)));
        const width = Math.max(16, Math.min(mw - left, Math.round(inputCrop.width)));
        const height = Math.max(16, Math.min(mh - top, Math.round(inputCrop.height)));
        pipeline = pipeline.extract({ left, top, width, height });
      }
      return await pipeline
        .resize(640, 640, { fit: 'contain', background: { r: 114, g: 114, b: 114 } })
        .jpeg({ quality: 88 })
        .toBuffer();
    } catch {
      return inferenceBuffer;
    }
  }

  async uploadSnapshot(frameBuffer, cameraId) {
    try {
      const res = await fetch(`${WEB_BASE}/api/cameras/snapshot`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'x-snapshot-id': `server_${cameraId}_${Date.now()}`
        },
        body: frameBuffer
      });
      const json = await res.json();
      return json.url || '';
    } catch {
      return '';
    }
  }

  async postDetection(cam, { type, severity, confidence, boundingBoxes, snapshotUrl, metadata, serviceSlug }) {
    if (!this.token) await this.login();
    try {
      const res = await fetch(`${API_BASE}/detections/ingest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`
        },
        body: JSON.stringify({
          camera_id: cam.id,
          branch_id: cam.branch_id || cam.branchId || '',
          ai_service_slug: serviceSlug || 'employee_monitoring',
          type,
          severity: severity || 'medium',
          confidence: parseFloat(confidence.toFixed(2)),
          bounding_boxes: JSON.stringify(boundingBoxes),
          snapshot_url: snapshotUrl || null,
          metadata: JSON.stringify({
            ...(metadata || {}),
            source: 'saqr-server-ai'
          })
        })
      });
      const data = await res.json();
      if (data.success) {
        if (data.deduplicated) {
          console.log(`[SERVER-AI] ⚡ Throttled duplicate: "${type}" on ${cam.name}`);
        } else {
          console.log(`[SERVER-AI] 🎯 Alert logged: "${type}" [${severity}] on ${cam.name}`);
        }
      }
    } catch (e) {
      console.error('[SERVER-AI] Ingest error:', e.message);
    }
  }

  async start() {
    console.log('[SERVER-AI] Initializing Saqr Primary Multi-Model AI Service...');
    await this.login();
    await this.ai.init();
    this.running = true;

    const runSweep = async () => {
      if (!this.running || this.isLoopRunning) return;
      this.isLoopRunning = true;
      try {
        await this.ai.reloadIfUpdated();
        if (!this.token) await this.login();

        let camsRes = await fetch(`${API_BASE}/cameras/`, {
          headers: { 'Authorization': `Bearer ${this.token}` }
        });
        if (camsRes.status === 401) {
          await this.login();
          camsRes = await fetch(`${API_BASE}/cameras/`, {
            headers: { 'Authorization': `Bearer ${this.token}` }
          });
        }

        const camsData = await camsRes.json();
        const cameras = (camsData.data || []).filter(cam => parseActiveModels(cam).length > 0);
        this.sweepCount += 1;

        let liveFrames = 0;
        let skippedNoFrame = 0;
        let skippedUnchanged = 0;
        let skippedGray = 0;
        let detectionsFound = 0;
        let eventsFound = 0;

        // Fetch all active camera frames concurrently to minimize network latency
        const fetchedResults = await Promise.allSettled(
          cameras.map(async (cam) => ({ cam, frameData: await this.fetchFrame(cam) }))
        );

        for (const item of fetchedResults) {
          if (item.status !== 'fulfilled') continue;
          const { cam, frameData } = item.value;
          try {
            if (!frameData || !frameData.buffer || frameData.buffer.length < 6000) {
              skippedNoFrame += 1;
              continue;
            }

            const now = Date.now();
            const prev = this.lastProcessedFrame.get(cam.id);
            if (frameData.frameTimestamp && prev && prev.tsHeader === frameData.frameTimestamp && (now - prev.wallTime) < 4000) {
              skippedUnchanged += 1;
              continue;
            }

            if (await isCorruptedGrayFrame(frameData.buffer)) {
              skippedGray += 1;
              continue;
            }

            this.lastProcessedFrame.set(cam.id, { tsHeader: frameData.frameTimestamp, wallTime: now });
            liveFrames += 1;

            const activeModels = parseActiveModels(cam);
            const roiPolygon = parseRoiPolygon(cam);
            const inferenceBuffer = roiPolygon
              ? await applyRoiMaskToFrame(frameData.buffer, roiPolygon)
              : frameData.buffer;

            const rawResult = await this.ai.detect(inferenceBuffer, activeModels);
            const fw = rawResult.frameWidth || 1280;
            const fh = rawResult.frameHeight || 720;
            const detections = roiPolygon
              ? filterByRoi(rawResult.detections, fw, fh, roiPolygon)
              : rawResult.detections;
            const persons = roiPolygon
              ? filterByRoi(rawResult.persons, fw, fh, roiPolygon)
              : rawResult.persons;

            if (!detections || detections.length === 0) continue;
            detectionsFound += detections.length;

            const events = this.pipeline.evaluateDetections(
              { ...cam, activeModels },
              detections,
              now,
              fw,
              fh,
              persons
            );

            if (!events || events.length === 0) continue;
            eventsFound += events.length;

            const snapshotUrl = await this.uploadSnapshot(frameData.buffer, cam.id);
            for (const ev of events) {
              let modelInputUrl = '';
              try {
                const modelInputBuf = await this.buildModelInputBuffer(inferenceBuffer, ev.inputCrop);
                modelInputUrl = await this.uploadSnapshot(
                  modelInputBuf,
                  `${cam.id}_minput_${ev.metadata?.model || 'ai'}`
                );
              } catch {}

              await this.postDetection(cam, {
                type: ev.type,
                severity: ev.severity,
                confidence: ev.confidence,
                boundingBoxes: ev.boundingBoxes,
                snapshotUrl,
                serviceSlug: ev.serviceSlug,
                metadata: {
                  ...(ev.metadata || {}),
                  ...(modelInputUrl ? { model_input_url: modelInputUrl, model_input_cropped: Boolean(ev.inputCrop) } : {}),
                  roi_applied: Boolean(roiPolygon)
                }
              });
            }
          } catch (camErr) {
            console.warn(`[SERVER-AI] Camera error (${cam.name || cam.id}):`, camErr.message);
          }
        }

        if (this.sweepCount === 1 || this.sweepCount % 10 === 0) {
          console.log(`[SERVER-AI] 📡 Sweep #${this.sweepCount}: ${liveFrames} scanned, ${skippedNoFrame} no-frame, ${skippedUnchanged} cached, ${skippedGray} gray, ${detectionsFound} detections, ${eventsFound} events`);
        }
      } catch (err) {
        console.warn('[SERVER-AI] Loop error:', err.message);
      } finally {
        this.isLoopRunning = false;
        if (this.running) {
          const isTrainingActive = fs.existsSync(TRAINING_LOCK_PATH);
          setTimeout(runSweep, isTrainingActive ? 4000 : 600);
        }
      }
    };

    runSweep();
  }
}

const detector = new ServerDetector();
detector.start();
