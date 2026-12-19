// Saqr Edge Agent — Direct DVR / NVR Auto-Discovery & Full Channel Importer
// Protocols supported: Hikvision ISAPI (HTTP/Digest), Dahua RPC (CGI), ONVIF Media Service, and Direct RTSP Probing
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const CameraWorker = require('./camera-worker');

class DvrConnector {
  constructor() {
    this.timeout = 3500;
  }

  /**
   * URL-encode credentials so special characters (@, #, :, /, %) never break RTSP URLs.
   */
  formatRtspAuth(username, password) {
    if (!username) return '';
    const u = encodeURIComponent(username);
    const p = password ? encodeURIComponent(password) : '';
    return p ? `${u}:${p}@` : `${u}@`;
  }

  /**
   * Helper: Generate Digest Authorization Header for Hikvision / Dahua / ONVIF
   */
  generateDigestAuth(method, uri, authHeader, username, password) {
    if (Array.isArray(authHeader)) {
      authHeader = authHeader.find(h => typeof h === 'string' && h.toLowerCase().startsWith('digest')) || authHeader[0] || '';
    }
    if (!authHeader || typeof authHeader !== 'string' || !authHeader.toLowerCase().startsWith('digest')) return null;

    const parseParams = (header) => {
      const params = {};
      const matches = header.replace(/^Digest\s+/i, '').match(/(\w+)="?([^",]+)"?/g) || [];
      for (const m of matches) {
        const [k, v] = m.split('=');
        if (k && v !== undefined) {
          params[k.trim()] = v.replace(/"/g, '').trim();
        }
      }
      return params;
    };

    const p = parseParams(authHeader);
    const realm = p.realm || '';
    const nonce = p.nonce || '';
    const qop = p.qop;
    const opaque = p.opaque || '';

    const ha1 = crypto.createHash('md5').update(`${username}:${realm}:${password}`).digest('hex');
    const ha2 = crypto.createHash('md5').update(`${method}:${uri}`).digest('hex');

    let response = '';
    const cnonce = crypto.randomBytes(8).toString('hex');
    const nc = '00000001';

    if (qop === 'auth' || (qop && qop.includes('auth'))) {
      response = crypto.createHash('md5').update(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`).digest('hex');
      return `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", qop=auth, nc=${nc}, cnonce="${cnonce}", response="${response}"${opaque ? `, opaque="${opaque}"` : ''}`;
    } else {
      response = crypto.createHash('md5').update(`${ha1}:${nonce}:${ha2}`).digest('hex');
      return `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}"${opaque ? `, opaque="${opaque}"` : ''}`;
    }
  }

  /**
   * Safe HTTP GET with Automatic Basic & Digest Auth handling
   */
  httpGet(ip, port, pathStr, username, password) {
    return new Promise((resolve) => {
      const options = {
        host: ip,
        port: port || 80,
        path: pathStr,
        method: 'GET',
        timeout: this.timeout,
        headers: {
          'Accept': '*/*',
          'User-Agent': 'Saqr-DVR-Client/1.3'
        }
      };

      if (username && password) {
        const basic = Buffer.from(`${username}:${password}`).toString('base64');
        options.headers['Authorization'] = `Basic ${basic}`;
      }

      const req = http.request(options, (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => {
          // If 401 Unauthorized with Digest challenge, retry with Digest auth
          if (res.statusCode === 401 && res.headers['www-authenticate'] && username && password) {
            const digest = this.generateDigestAuth('GET', pathStr, res.headers['www-authenticate'], username, password);
            if (digest) {
              const retryOptions = { ...options, headers: { ...options.headers, 'Authorization': digest } };
              const retryReq = http.request(retryOptions, (retryRes) => {
                let retryBody = '';
                retryRes.on('data', c => { retryBody += c; });
                retryRes.on('end', () => {
                  resolve({ statusCode: retryRes.statusCode, body: retryBody, headers: retryRes.headers });
                });
              });
              retryReq.on('error', () => resolve({ statusCode: 500, body: '' }));
              retryReq.on('timeout', () => { retryReq.destroy(); resolve({ statusCode: 408, body: '' }); });
              retryReq.end();
              return;
            }
          }
          resolve({ statusCode: res.statusCode, body, headers: res.headers });
        });
      });

      req.on('error', (err) => resolve({ statusCode: 500, body: '', error: err.message }));
      req.on('timeout', () => { req.destroy(); resolve({ statusCode: 408, body: '', error: 'Timeout' }); });
      req.end();
    });
  }

  /**
   * Authenticated RTSP DESCRIBE probe: verifies credentials AND confirms the channel
   * actually advertises a video track (m=video). Rejects 401/404/empty channels.
   * Returns { ok: boolean, authError: boolean }.
   */
  probeRtspChannel(ip, port, pathStr, username, password) {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      socket.setTimeout(2500);
      const rtspUrl = `rtsp://${ip}:${port || 554}${pathStr}`;
      let step = 1;
      let buffer = '';
      let settled = false;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        try { socket.destroy(); } catch {}
        resolve(result);
      };

      socket.connect(port || 554, ip, () => {
        const reqStr = `DESCRIBE ${rtspUrl} RTSP/1.0\r\nCSeq: 1\r\nAccept: application/sdp\r\n\r\n`;
        socket.write(reqStr);
      });

      socket.on('data', (data) => {
        buffer += data.toString();
        if (!buffer.includes('\r\n\r\n')) return;

        const firstLine = buffer.split('\r\n')[0] || '';

        if (firstLine.includes(' 200 ')) {
          // Wait briefly for SDP body if not yet received
          if (buffer.includes('m=video')) {
            return finish({ ok: true, authError: false });
          }
          // Check Content-Length to see if body is complete
          const clMatch = buffer.match(/Content-Length:\s*(\d+)/i);
          const bodyPart = buffer.split('\r\n\r\n').slice(1).join('\r\n\r\n');
          if (!clMatch || bodyPart.length >= parseInt(clMatch[1], 10)) {
            return finish({ ok: bodyPart.includes('m=video'), authError: false });
          }
          return;
        }

        if (firstLine.includes(' 401 ')) {
          if (step === 1 && username) {
            step = 2;
            const authHeaders = [];
            for (const line of buffer.split('\r\n')) {
              if (line.toLowerCase().startsWith('www-authenticate:')) {
                authHeaders.push(line.slice('www-authenticate:'.length).trim());
              }
            }
            let authVal = this.generateDigestAuth('DESCRIBE', rtspUrl, authHeaders, username, password || '');
            if (!authVal) {
              const basic = Buffer.from(`${username}:${password || ''}`).toString('base64');
              authVal = `Basic ${basic}`;
            }
            buffer = '';
            const req2 = `DESCRIBE ${rtspUrl} RTSP/1.0\r\nCSeq: 2\r\nAccept: application/sdp\r\nAuthorization: ${authVal}\r\n\r\n`;
            socket.write(req2);
            return;
          }
          return finish({ ok: false, authError: true });
        }

        // Any 404 / 454 / 500 / 503 means channel does not exist or has no stream
        return finish({ ok: false, authError: false });
      });

      socket.on('timeout', () => finish({ ok: false, authError: false }));
      socket.on('error', () => finish({ ok: false, authError: false }));
      socket.on('close', () => finish({ ok: false, authError: false }));
    });
  }

  /**
   * Verify each candidate channel actually delivers a live video frame via FFmpeg.
   * Drops unplugged, dead, or no-signal channels before importing.
   */
  async verifyLiveChannels(channels, maxConcurrency = 4) {
    if (!Array.isArray(channels) || channels.length === 0) return [];
    const worker = new CameraWorker();
    const verified = [];
    let idx = 0;

    const runOne = async () => {
      while (idx < channels.length) {
        const ch = channels[idx++];
        const urlsToTry = [ch.subRtspUrl, ch.mainRtspUrl].filter(Boolean);
        let hasLiveFrame = false;
        let workingUrl = null;

        for (const url of urlsToTry) {
          try {
            const frame = await worker.captureFrame(url, 6500, false);
            if (frame && frame.length > 4000) {
              hasLiveFrame = true;
              workingUrl = url;
              break;
            }
          } catch {
            // Try next URL variant
          }
        }

        if (hasLiveFrame) {
          // If only sub-stream or main-stream worked, keep channel active
          if (workingUrl === ch.subRtspUrl && !ch.mainRtspUrl) {
            ch.mainRtspUrl = workingUrl;
          }
          verified.push(ch);
        } else {
          console.log(`[DVR-CONNECTOR] ⏭️ Skipping channel ${ch.channelNumber} (${ch.name}) — no active video stream.`);
        }
      }
    };

    const workers = [];
    const count = Math.min(maxConcurrency, channels.length);
    for (let i = 0; i < count; i++) workers.push(runOne());
    await Promise.all(workers);

    verified.sort((a, b) => a.channelNumber - b.channelNumber);
    return verified;
  }

  /**
   * Hikvision / EZVIZ / HiLook ISAPI Channel Extractor
   */
  async fetchHikvision(ip, port, rtspPort, username, password) {
    const authPart = this.formatRtspAuth(username, password);
    // 1. Device Info
    const devRes = await this.httpGet(ip, port, '/ISAPI/System/deviceInfo', username, password);
    if (devRes.statusCode === 401) {
      return { success: false, authError: true, channels: [] };
    }
    let model = 'Hikvision DVR/NVR';
    let serial = '';
    let firmware = '';
    let devName = 'DVR System';

    if (devRes.body) {
      const mMatch = devRes.body.match(/<model>([^<]+)<\/model>/i);
      const sMatch = devRes.body.match(/<serialNumber>([^<]+)<\/serialNumber>/i);
      const fMatch = devRes.body.match(/<firmwareVersion>([^<]+)<\/firmwareVersion>/i);
      const dMatch = devRes.body.match(/<deviceName>([^<]+)<\/deviceName>/i);
      if (mMatch) model = mMatch[1].trim();
      if (sMatch) serial = sMatch[1].trim();
      if (fMatch) firmware = fMatch[1].trim();
      if (dMatch) devName = dMatch[1].trim();
    }

    const channels = [];

    // 2. Fetch Analog/BNC Video Inputs (DVRs)
    const analogRes = await this.httpGet(ip, port, '/ISAPI/System/Video/inputs/channels', username, password);
    if (analogRes.body && analogRes.body.includes('VideoInputChannel')) {
      const regex = /<VideoInputChannel[\s\S]*?<\/VideoInputChannel>/gi;
      const matches = analogRes.body.match(regex) || [];

      for (let i = 0; i < matches.length; i++) {
        const chXml = matches[i];
        if (/<videoInputEnabled>\s*false\s*<\/videoInputEnabled>/i.test(chXml) || /<online>\s*false\s*<\/online>/i.test(chXml)) {
          continue;
        }
        const idMatch = chXml.match(/<id>(\d+)<\/id>/i);
        const nameMatch = chXml.match(/<name>([^<]+)<\/name>/i);
        const chNum = idMatch ? parseInt(idMatch[1], 10) : i + 1;
        const rawName = nameMatch && nameMatch[1].trim() ? nameMatch[1].trim() : '';
        const chName = (!rawName || rawName === 'Camera 01' || rawName.toLowerCase() === 'camera')
          ? `كاميرا ${chNum} (قناة CH${chNum})`
          : `كاميرا ${chNum} (${rawName})`;

        channels.push({
          channelNumber: chNum,
          name: chName,
          status: 'online',
          resolution: '1080p',
          type: 'Analog/BNC',
          mainRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/Streaming/Channels/${chNum}01`,
          subRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/Streaming/Channels/${chNum}02`,
          dvrIp: ip,
          dvrChannel: `CH${chNum}`,
          brand: 'Hikvision'
        });
      }
    }

    // 3. Fetch IP Digital Channels (NVRs / Hybrid DVRs)
    const digitalRes = await this.httpGet(ip, port, '/ISAPI/ContentMgmt/InputProxy/channels', username, password);
    if (digitalRes.body && digitalRes.body.includes('InputProxyChannel')) {
      const regex = /<InputProxyChannel[\s\S]*?<\/InputProxyChannel>/gi;
      const matches = digitalRes.body.match(regex) || [];

      for (let i = 0; i < matches.length; i++) {
        const chXml = matches[i];
        const idMatch = chXml.match(/<id>(\d+)<\/id>/i);
        const nameMatch = chXml.match(/<name>([^<]+)<\/name>/i);
        const ipMatch = chXml.match(/<ipAddress>([^<]+)<\/ipAddress>/i);
        const proxyIp = ipMatch ? ipMatch[1].trim() : '';

        // Skip unassigned slots (no IP address or 0.0.0.0) in 16/32 channel NVRs
        if (!proxyIp || proxyIp === '0.0.0.0' || proxyIp === '::') {
          continue;
        }

        const chNum = idMatch ? parseInt(idMatch[1], 10) : i + 1;
        
        // Skip if already captured
        if (channels.some(c => c.channelNumber === chNum)) continue;

        const rawName = nameMatch && nameMatch[1].trim() ? nameMatch[1].trim() : '';
        const chName = (!rawName || rawName === 'Camera 01' || rawName.toLowerCase() === 'camera')
          ? `كاميرا ${chNum} (D${chNum})`
          : `كاميرا ${chNum} (${rawName})`;

        channels.push({
          channelNumber: chNum,
          name: chName,
          status: 'online',
          resolution: '1080p',
          type: 'IP Camera',
          mainRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/Streaming/Channels/${chNum}01`,
          subRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/Streaming/Channels/${chNum}02`,
          dvrIp: ip,
          dvrChannel: `CH${chNum}`,
          brand: 'Hikvision'
        });
      }
    }

    // 4. Fetch Streaming Channels (/ISAPI/Streaming/channels) as additional discovery source
    try {
      const streamRes = await this.httpGet(ip, port, '/ISAPI/Streaming/channels', username, password);
      if (streamRes.body && streamRes.body.includes('StreamingChannel')) {
        const regex = /<StreamingChannel[\s\S]*?<\/StreamingChannel>/gi;
        const matches = streamRes.body.match(regex) || [];

        for (const chXml of matches) {
          const idMatch = chXml.match(/<id>(\d+)<\/id>/i);
          const nameMatch = chXml.match(/<channelName>([^<]+)<\/channelName>/i) || chXml.match(/<name>([^<]+)<\/name>/i);
          const enabledMatch = chXml.match(/<enabled>([^<]+)<\/enabled>/i);
          if (enabledMatch && enabledMatch[1].trim().toLowerCase() === 'false') continue;
          if (!idMatch) continue;

          const rawId = parseInt(idMatch[1], 10);
          // Only process main streams (e.g. 101, 201, ..., 1101, or 1..16)
          if (rawId > 100 && rawId % 100 !== 1) continue; // skip sub-streams (102, 202, etc.)

          const chNum = rawId >= 100 ? Math.floor(rawId / 100) : rawId;
          if (channels.some(c => c.channelNumber === chNum)) continue;

          const rawName = nameMatch && nameMatch[1].trim() ? nameMatch[1].trim() : '';
          const chName = (!rawName || rawName === 'Camera 01' || rawName.toLowerCase() === 'camera')
            ? `كاميرا ${chNum} (قناة CH${chNum})`
            : `كاميرا ${chNum} (${rawName})`;

          channels.push({
            channelNumber: chNum,
            name: chName,
            status: 'online',
            resolution: '1080p',
            type: 'Streaming Channel',
            mainRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/Streaming/Channels/${chNum}01`,
            subRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/Streaming/Channels/${chNum}02`,
            dvrIp: ip,
            dvrChannel: `CH${chNum}`,
            brand: 'Hikvision'
          });
        }
      }
    } catch {
      // Ignore streaming channels query error and proceed with discovered channels
    }

    // Sort channels by channelNumber ascending
    channels.sort((a, b) => a.channelNumber - b.channelNumber);

    return {
      success: true,
      brand: 'Hikvision ISAPI',
      device: { model, serial, firmware, devName, ip, totalChannels: channels.length },
      channels
    };
  }

  /**
   * Dahua / IMOU / CP Plus CGI Channel Extractor
   */
  async fetchDahua(ip, port, rtspPort, username, password) {
    const authPart = this.formatRtspAuth(username, password);
    // 1. Device Info
    const sysRes = await this.httpGet(ip, port, '/cgi-bin/magicBox.cgi?action=getSystemInfo', username, password);
    if (sysRes.statusCode === 401) {
      return { success: false, authError: true, channels: [] };
    }
    let model = 'Dahua DVR/XVR';
    let serial = '';
    if (sysRes.body) {
      const mMatch = sysRes.body.match(/deviceType=([^\r\n]+)/i);
      const sMatch = sysRes.body.match(/serialNumber=([^\r\n]+)/i);
      if (mMatch) model = mMatch[1].trim();
      if (sMatch) serial = sMatch[1].trim();
    }

    // 2. Channel Titles
    const titleRes = await this.httpGet(ip, port, '/cgi-bin/configManager.cgi?action=getConfig&name=ChannelTitle', username, password);
    const channels = [];

    if (titleRes.body && titleRes.body.includes('ChannelTitle')) {
      const lines = titleRes.body.split('\n');
      for (const line of lines) {
        const match = line.match(/table\.ChannelTitle\[(\d+)\]\.Name=([^\r\n]+)/i);
        if (match) {
          const idx = parseInt(match[1], 10);
          const chNum = idx + 1;
          const chName = match[2].trim() || `كاميرا ${chNum} (Dahua CH${chNum})`;

          channels.push({
            channelNumber: chNum,
            name: chName,
            status: 'online',
            resolution: '1080p',
            type: 'Dahua Stream',
            mainRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/cam/realmonitor?channel=${chNum}&subtype=0`,
            subRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/cam/realmonitor?channel=${chNum}&subtype=1`,
            dvrIp: ip,
            dvrChannel: `CH${chNum}`,
            brand: 'Dahua'
          });
        }
      }
    }

    return {
      success: true,
      brand: 'Dahua CGI',
      device: { model, serial, firmware: '', devName: model, ip, totalChannels: channels.length },
      channels
    };
  }

  /**
   * Universal Fallback: Rapid Parallel RTSP Prober (Up to 16/32 Channels)
   */
  async probeChannelsFallback(ip, rtspPort, username, password, maxChannels = 16) {
    const authPart = this.formatRtspAuth(username, password);
    const channels = [];
    const probePromises = [];
    let sawAuthError = false;

    for (let ch = 1; ch <= maxChannels; ch++) {
      probePromises.push(
        (async (channelNum) => {
          // Test Hikvision standard path (authenticated DESCRIBE + m=video)
          const hikPath = `/Streaming/Channels/${channelNum}01`;
          const hikProbe = await this.probeRtspChannel(ip, rtspPort, hikPath, username, password);
          if (hikProbe.authError) sawAuthError = true;
          if (hikProbe.ok) {
            return {
              channelNumber: channelNum,
              name: `كاميرا ${channelNum} (قناة CH${channelNum})`,
              status: 'online',
              resolution: '1080p',
              type: 'RTSP Stream',
              mainRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/Streaming/Channels/${channelNum}01`,
              subRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/Streaming/Channels/${channelNum}02`,
              dvrIp: ip,
              dvrChannel: `CH${channelNum}`,
              brand: 'Hikvision Compatible'
            };
          }

          // Test Dahua standard path
          const dahuaPath = `/cam/realmonitor?channel=${channelNum}&subtype=0`;
          const dahuaProbe = await this.probeRtspChannel(ip, rtspPort, dahuaPath, username, password);
          if (dahuaProbe.authError) sawAuthError = true;
          if (dahuaProbe.ok) {
            return {
              channelNumber: channelNum,
              name: `كاميرا ${channelNum} (قناة CH${channelNum})`,
              status: 'online',
              resolution: '1080p',
              type: 'RTSP Stream',
              mainRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/cam/realmonitor?channel=${channelNum}&subtype=0`,
              subRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/cam/realmonitor?channel=${channelNum}&subtype=1`,
              dvrIp: ip,
              dvrChannel: `CH${channelNum}`,
              brand: 'Dahua Compatible'
            };
          }

          // Test Generic /ch{N}/main
          const genericPath = `/ch${channelNum}/main`;
          const genericProbe = await this.probeRtspChannel(ip, rtspPort, genericPath, username, password);
          if (genericProbe.authError) sawAuthError = true;
          if (genericProbe.ok) {
            return {
              channelNumber: channelNum,
              name: `كاميرا ${channelNum} (قناة CH${channelNum})`,
              status: 'online',
              resolution: '1080p',
              type: 'RTSP Stream',
              mainRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/ch${channelNum}/main`,
              subRtspUrl: `rtsp://${authPart}${ip}:${rtspPort}/ch${channelNum}/sub`,
              dvrIp: ip,
              dvrChannel: `CH${channelNum}`,
              brand: 'Generic RTSP'
            };
          }

          return null;
        })(ch)
      );
    }

    const results = await Promise.all(probePromises);
    for (const r of results) {
      if (r) channels.push(r);
    }

    return {
      success: channels.length > 0,
      authError: sawAuthError && channels.length === 0,
      brand: channels[0]?.brand || 'Generic DVR',
      device: { model: 'DVR Multi-Channel System', ip, totalChannels: channels.length },
      channels
    };
  }

  /**
   * Auto-discover the primary DVR/NVR IP on the local network when IP is omitted.
   */
  async discoverPrimaryDvrIp() {
    const CameraScanner = require('./camera-scanner');
    const scanner = new CameraScanner();
    const results = await scanner.scanNetwork();
    if (!Array.isArray(results) || results.length === 0) {
      return null;
    }

    const byIp = new Map();
    for (const item of results) {
      if (!item || !item.ip) continue;
      const prev = byIp.get(item.ip) || { ip: item.ip, count: 0, brand: item.brand || '' };
      prev.count += 1;
      if (!prev.brand && item.brand) prev.brand = item.brand;
      byIp.set(item.ip, prev);
    }

    const sorted = Array.from(byIp.values()).sort((a, b) => b.count - a.count);
    return sorted[0]?.ip || null;
  }

  /**
   * Main Entrypoint: Auto-Detect and Extract All DVR Channels & Metadata
   */
  async extractDvrChannels({ ip, httpPort = 80, rtspPort = 554, username = 'admin', password = '', brand = 'auto', maxChannels = 16 }) {
    let targetIp = (ip || '').trim();
    if (!targetIp) {
      console.log('[DVR-CONNECTOR] 🔍 No IP provided — auto-discovering DVR/NVR on local network...');
      targetIp = await this.discoverPrimaryDvrIp();
      if (!targetIp) {
        throw new Error('لم يتم العثور على أي جهاز DVR/NVR تلقائياً في الشبكة المحلية. يرجى التأكد من توصيل الجهاز أو إدخال عنوان الـ IP يدوياً.');
      }
      console.log(`[DVR-CONNECTOR] 📡 Auto-discovered DVR IP: ${targetIp}`);
    }
    ip = targetIp;

    console.log(`[DVR-CONNECTOR] 🔍 Connecting to DVR at ${ip}:${httpPort || 80} (User: ${username})...`);

    let candidateResult = null;
    let sawAuthError = false;

    // 1. Try Hikvision ISAPI first if auto or hikvision
    if (brand === 'auto' || brand === 'hikvision') {
      try {
        const hikResult = await this.fetchHikvision(ip, httpPort, rtspPort, username, password);
        if (hikResult?.authError) sawAuthError = true;
        if (hikResult && hikResult.channels && hikResult.channels.length > 0) {
          console.log(`[DVR-CONNECTOR] ✅ Hikvision ISAPI found ${hikResult.channels.length} candidate channels.`);
          candidateResult = hikResult;
        }
      } catch (err) {
        console.warn('[DVR-CONNECTOR] Hikvision ISAPI failed:', err.message);
      }
    }

    // 2. Try Dahua CGI if auto or dahua
    if (!candidateResult && (brand === 'auto' || brand === 'dahua')) {
      try {
        const dahuaResult = await this.fetchDahua(ip, httpPort, rtspPort, username, password);
        if (dahuaResult?.authError) sawAuthError = true;
        if (dahuaResult && dahuaResult.channels && dahuaResult.channels.length > 0) {
          console.log(`[DVR-CONNECTOR] ✅ Dahua CGI found ${dahuaResult.channels.length} candidate channels.`);
          candidateResult = dahuaResult;
        }
      } catch (err) {
        console.warn('[DVR-CONNECTOR] Dahua CGI failed:', err.message);
      }
    }

    // 3. Fallback: Authenticated Parallel RTSP Probing
    if (!candidateResult) {
      console.log(`[DVR-CONNECTOR] ⚡ Running authenticated RTSP channel prober on port ${rtspPort}...`);
      const fallbackResult = await this.probeChannelsFallback(ip, rtspPort, username, password, maxChannels);
      if (fallbackResult?.authError) sawAuthError = true;
      if (fallbackResult && fallbackResult.channels && fallbackResult.channels.length > 0) {
        console.log(`[DVR-CONNECTOR] ✅ RTSP Prober found ${fallbackResult.channels.length} candidate channels.`);
        candidateResult = fallbackResult;
      }
    }

    // 4. Verify live video stream for every candidate channel so dead/unplugged channels are never imported
    if (candidateResult && candidateResult.channels.length > 0) {
      console.log(`[DVR-CONNECTOR] 🎥 Verifying live video stream for ${candidateResult.channels.length} candidate channel(s)...`);
      const liveChannels = await this.verifyLiveChannels(candidateResult.channels, 4);
      console.log(`[DVR-CONNECTOR] ✅ Verified ${liveChannels.length}/${candidateResult.channels.length} channel(s) with active live video.`);

      if (liveChannels.length > 0) {
        return {
          ...candidateResult,
          device: { ...candidateResult.device, totalChannels: liveChannels.length },
          channels: liveChannels
        };
      }
    }

    // 5. Clear actionable error if auth failed or no live streams exist
    if (sawAuthError) {
      throw new Error(`فشل تسجيل الدخول إلى جهاز الـ DVR (${ip}): اسم المستخدم أو كلمة المرور غير صحيحة.`);
    }

    throw new Error(`تم الاتصال بجهاز الـ DVR (${ip}) ولكن لم يتم العثور على أي كاميرا بها بث مباشر فعّال. تأكد من صحة كلمة المرور وتفعيل RTSP وتوصيل الكاميرات.`);
  }
}

module.exports = new DvrConnector();
