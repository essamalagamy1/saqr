// Saqr Edge Agent — Lightweight Cloud Frame Relay & Alert Poller
// All AI inference (YOLO26 multi-model + ByteTrack + Arbitration) runs on the Cloud Server.
// The Windows Edge Agent solely captures RTSP frames (720p) and streams them efficiently.

const CameraWorker = require('./camera-worker');
const ApiClient = require('./api-client');

class AgentRunner {
  constructor(store, onDetection) {
    this.store = store;
    this.onDetection = onDetection;
    this.cameraWorker = new CameraWorker();
    this.apiClient = null;
    this.running = false;
    this.cameraBusy = new Map(); // cameraId -> boolean
    this.lastFrameUpload = new Map(); // cameraId -> timestamp
    this.seenDetectionIds = new Set();
    this.pollTimer = null;
    this.stats = {
      framesProcessed: 0,
      detectionsFound: 0,
      detectionsSent: 0,
      errors: 0,
      startedAt: null,
    };
  }

  async start() {
    if (this.running) return;
    this.running = true;
    this.stats.startedAt = new Date();

    console.log('[AGENT] 🚀 Starting Saqr Lightweight RTSP Cloud Relay...');

    const serverUrl = this.store.get('serverUrl');
    const accessToken = this.store.get('accessToken');
    this.apiClient = new ApiClient(serverUrl, accessToken);

    this.reloadCameras();
    this._startDetectionPoller();
  }

  reloadCameras() {
    if (!this.running) return;
    console.log('[AGENT] Refreshing active camera relays...');
    this.cameraWorker.stopAll();
    this.cameraBusy.clear();

    const serverUrl = this.store.get('serverUrl');
    const accessToken = this.store.get('accessToken');
    this.apiClient = new ApiClient(serverUrl, accessToken);

    const cameras = this.store.get('cameras', []).filter(c => c.enabled !== false);
    if (cameras.length === 0) {
      console.log('[AGENT] No enabled cameras found. Waiting for cameras to be added...');
      return;
    }

    console.log(`[AGENT] Starting 1 FPS RTSP capture (up to 720p) for ${cameras.length} camera(s)...`);

    let delay = 0;
    for (const camera of cameras) {
      // Prefer main stream (capped at 1280x720 by ffmpeg) for crisp hand/phone/mask AI detection on server
      let streamUrl = camera.useSubStream
        ? (camera.subRtspUrl || camera.rtspUrl)
        : (camera.rtspUrl || camera.subRtspUrl);
      if (!streamUrl) continue;

      if (camera.rtspUrl && camera.rtspUrl.includes('@') && !streamUrl.includes('@')) {
        const authMatch = camera.rtspUrl.match(/^rtsp[s]?:\/\/([^@]+)@/i);
        if (authMatch) {
          streamUrl = streamUrl.replace(/^rtsp[s]?:\/\//i, `rtsp://${authMatch[1]}@`);
        }
      }

      setTimeout(() => {
        if (!this.running) return;
        const sanitizedUrl = streamUrl.replace(/\/\/[^@]+@/, '//***:***@');
        console.log(`[AGENT] 🎥 Activating cloud relay stream: ${camera.name} (${sanitizedUrl})`);

        this.cameraWorker.startCapture(
          camera.id,
          streamUrl,
          1, // 1 FPS relay — light on Windows & network, fast enough for server AI sweeps
          async (cameraId, frameBuffer) => {
            if (!this.running) return;
            await this._relayFrame(camera, frameBuffer);
          }
        );
      }, delay);
      delay += 350;
    }
  }

  _extractIpAndChannel(camera) {
    let ip = camera.dvrIp;
    if (!ip && camera.rtspUrl) {
      const m = camera.rtspUrl.match(/@?([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})/);
      if (m) ip = m[1];
    }
    let ch = camera.dvrChannel
      ? camera.dvrChannel.toUpperCase().trim()
      : (camera.channel ? `CH${camera.channel}` : '');
    if (!ch && camera.rtspUrl) {
      const chMatch = camera.rtspUrl.match(/\/Streaming\/Channels\/(\d{1,2})(?:01|02|03)/i) ||
                      camera.rtspUrl.match(/\/cam\/realmonitor\?channel=(\d+)/i) ||
                      camera.rtspUrl.match(/\/ch(\d+)\//i) ||
                      camera.rtspUrl.match(/\/(\d{1,2})01\b/i);
      if (chMatch) ch = `CH${parseInt(chMatch[1], 10)}`;
    }
    return { ip: ip || '', ch: ch || 'CH1' };
  }

  async _relayFrame(camera, frameBuffer) {
    if (!frameBuffer || frameBuffer.length < 6000 || !this.apiClient) return;
    if (this.cameraBusy.get(camera.id)) return;

    const now = Date.now();
    const intervalSec = Math.max(1, parseInt(this.store.get('detectionInterval', 1), 10) || 1);
    const minGapMs = Math.max(1000, intervalSec * 1000);
    const lastUpload = this.lastFrameUpload.get(camera.id) || 0;
    if (now - lastUpload < minGapMs) return;

    this.cameraBusy.set(camera.id, true);
    try {
      this.lastFrameUpload.set(camera.id, now);
      const { ip, ch } = this._extractIpAndChannel(camera);
      await this.apiClient.uploadCameraFrame(camera.id, ip, ch, frameBuffer);
      this.stats.framesProcessed++;
      this.stats.detectionsSent++;
    } catch {
      this.stats.errors++;
    } finally {
      this.cameraBusy.set(camera.id, false);
    }
  }

  _startDetectionPoller() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    let initialized = false;

    const poll = async () => {
      if (!this.running || !this.apiClient || !this.apiClient.accessToken) return;
      try {
        const recent = await this.apiClient.getRecentDetections(15);
        if (!Array.isArray(recent)) return;

        if (!initialized) {
          for (const d of recent) {
            if (d.id) this.seenDetectionIds.add(d.id);
          }
          initialized = true;
          return;
        }

        for (const d of recent.slice().reverse()) {
          if (!d.id || this.seenDetectionIds.has(d.id)) continue;
          this.seenDetectionIds.add(d.id);
          if (this.seenDetectionIds.size > 200) {
            const firstKey = this.seenDetectionIds.values().next().value;
            this.seenDetectionIds.delete(firstKey);
          }

          this.stats.detectionsFound++;
          if (this.onDetection) {
            this.onDetection({
              ...d,
              timestamp: d.detected_at || d.created_at || new Date().toISOString(),
            });
          }
        }
      } catch {
        // Non-blocking poll
      }
    };

    poll();
    this.pollTimer = setInterval(poll, 5000);
  }

  stop() {
    this.running = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.cameraWorker.stopAll();
    this.cameraBusy.clear();
    console.log('[AGENT] Stopped.');
  }

  getStats() {
    return { ...this.stats };
  }
}

module.exports = AgentRunner;
