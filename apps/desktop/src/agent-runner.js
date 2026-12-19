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
    this.pendingTimers = [];
    this.pollTimer = null;
    this.liveDemandTimer = null;
    this.activeLivePushes = new Set();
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
    this._startLiveDemandPoller();
  }

  _clearPendingTimers() {
    for (const t of this.pendingTimers) {
      clearTimeout(t);
    }
    this.pendingTimers = [];
  }

  reloadCameras() {
    if (!this.running) return;
    console.log('[AGENT] Refreshing active camera relays...');
    this._clearPendingTimers();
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

    const useSubByScale = cameras.length > 6;
    const captureFps = cameras.length > 8 ? 0.5 : 1;
    console.log(`[AGENT] Starting ${captureFps} FPS RTSP capture (${useSubByScale ? 'Sub-Stream for multi-channel DVR' : '720p Main-Stream'}) for ${cameras.length} camera(s)...`);

    let delay = 0;
    for (const camera of cameras) {
      // Use Sub-Stream when >6 cameras (prevents Hikvision/Dahua DVR session exhaustion & upload saturation)
      let streamUrl = (camera.useSubStream || useSubByScale)
        ? (camera.subRtspUrl || camera.rtspUrl)
        : (camera.rtspUrl || camera.subRtspUrl);
      if (!streamUrl) continue;

      if (camera.rtspUrl && camera.rtspUrl.includes('@') && !streamUrl.includes('@')) {
        const authMatch = camera.rtspUrl.match(/^rtsp[s]?:\/\/([^@]+)@/i);
        if (authMatch) {
          streamUrl = streamUrl.replace(/^rtsp[s]?:\/\//i, `rtsp://${authMatch[1]}@`);
        }
      }

      const timer = setTimeout(() => {
        if (!this.running) return;
        const sanitizedUrl = streamUrl.replace(/\/\/[^@]+@/, '//***:***@');
        console.log(`[AGENT] 🎥 Activating cloud relay stream: ${camera.name} (${sanitizedUrl})`);

        this.cameraWorker.startCapture(
          camera.id,
          streamUrl,
          captureFps,
          async (cameraId, frameBuffer) => {
            if (!this.running) return;
            await this._relayFrame(camera, frameBuffer);
          }
        );
      }, delay);
      this.pendingTimers.push(timer);
      delay += 500;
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

  _startLiveDemandPoller() {
    if (this.liveDemandTimer) clearInterval(this.liveDemandTimer);

    const checkDemand = async () => {
      if (!this.running || !this.apiClient) return;
      try {
        const demand = await this.apiClient.getLiveStreamDemand();
        if (!demand || !Array.isArray(demand.activeCameraIds)) return;

        const wanted = new Set(demand.activeCameraIds);
        const pushHost = demand.rtspPushHost || 'smartoperation.tech';
        const pushPort = demand.rtspPushPort || 8554;
        const localCameras = this.store.get('cameras', []).filter(c => c.enabled !== false);
        const localById = new Map(localCameras.map(c => [c.id, c]));

        // Stop pushes for cameras no longer being watched
        for (const camId of Array.from(this.activeLivePushes)) {
          if (!wanted.has(camId) || !localById.has(camId)) {
            console.log(`[LIVE-PUSH] ⏹️ Stopping on-demand live stream for ${camId}`);
            this.cameraWorker.stopRtspPush(camId);
            this.activeLivePushes.delete(camId);
          }
        }

        // Start pushes for local cameras currently requested by viewers
        for (const camId of wanted) {
          if (this.activeLivePushes.has(camId)) continue;
          const cam = localById.get(camId);
          if (!cam) continue;

          let sourceUrl = cam.subRtspUrl || cam.rtspUrl;
          if (!sourceUrl) continue;
          if (cam.rtspUrl && cam.rtspUrl.includes('@') && !sourceUrl.includes('@')) {
            const authMatch = cam.rtspUrl.match(/^rtsp[s]?:\/\/([^@]+)@/i);
            if (authMatch) {
              sourceUrl = sourceUrl.replace(/^rtsp[s]?:\/\//i, `rtsp://${authMatch[1]}@`);
            }
          }

          const targetUrl = `rtsp://${pushHost}:${pushPort}/cam_${camId}`;
          console.log(`[LIVE-PUSH] 📡 Starting on-demand WebRTC live push for ${cam.name} -> ${targetUrl}`);
          this.cameraWorker.startRtspPush(camId, sourceUrl, targetUrl);
          this.activeLivePushes.add(camId);
        }
      } catch {
        // Non-blocking poll
      }
    };

    checkDemand();
    this.liveDemandTimer = setInterval(checkDemand, 3000);
  }

  stop() {
    this.running = false;
    this._clearPendingTimers();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.liveDemandTimer) {
      clearInterval(this.liveDemandTimer);
      this.liveDemandTimer = null;
    }
    this.activeLivePushes.clear();
    this.cameraWorker.stopAll();
    this.cameraBusy.clear();
    console.log('[AGENT] Stopped.');
  }

  getStats() {
    return { ...this.stats };
  }
}

module.exports = AgentRunner;
