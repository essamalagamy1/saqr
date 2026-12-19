'use client';

import React, { useEffect, useRef, useState } from 'react';
import { LiveStreamPlayer } from './live-stream-player';

interface WebRtcStreamPlayerProps {
  cameraId: string;
  cameraName: string;
  ip?: string;
  channel?: string;
  className?: string;
}

export function WebRtcStreamPlayer({
  cameraId,
  cameraName,
  ip = '',
  channel = 'CH1',
  className = 'w-full h-full',
}: WebRtcStreamPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const [webrtcLive, setWebrtcLive] = useState(false);
  const [statusLabel, setStatusLabel] = useState<'connecting' | 'live' | 'fallback'>('connecting');

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const sendDemand = (action: 'start' | 'stop') => {
      fetch('/api/cameras/live-stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cameraId, action }),
        keepalive: action === 'stop',
      }).catch(() => {});
    };

    // Signal demand immediately + heartbeat every 15s
    sendDemand('start');
    const heartbeat = setInterval(() => sendDemand('start'), 15_000);

    const cleanupPc = () => {
      if (pcRef.current) {
        try {
          pcRef.current.ontrack = null;
          pcRef.current.onconnectionstatechange = null;
          pcRef.current.close();
        } catch {}
        pcRef.current = null;
      }
    };

    const connectWebRtc = async () => {
      if (cancelled) return;
      cleanupPc();

      try {
        const pc = new RTCPeerConnection({
          iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
        });
        pcRef.current = pc;

        pc.addTransceiver('video', { direction: 'recvonly' });

        pc.ontrack = (evt) => {
          if (cancelled) return;
          const videoEl = videoRef.current;
          if (videoEl && evt.streams && evt.streams[0]) {
            videoEl.srcObject = evt.streams[0];
            videoEl.play().catch(() => {});
            setWebrtcLive(true);
            setStatusLabel('live');
          }
        };

        pc.onconnectionstatechange = () => {
          if (cancelled) return;
          if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected' || pc.connectionState === 'closed') {
            setWebrtcLive(false);
            setStatusLabel('connecting');
            if (!retryTimer) {
              retryTimer = setTimeout(() => {
                retryTimer = null;
                connectWebRtc();
              }, 2500);
            }
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        // Wait briefly for ICE candidates (max 1.2s)
        await new Promise<void>((resolve) => {
          if (pc.iceGatheringState === 'complete') return resolve();
          const t = setTimeout(resolve, 1200);
          pc.onicegatheringstatechange = () => {
            if (pc.iceGatheringState === 'complete') {
              clearTimeout(t);
              resolve();
            }
          };
        });

        if (cancelled || !pc.localDescription?.sdp) return;

        const res = await fetch(`/api/cameras/whep/${encodeURIComponent(cameraId)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/sdp' },
          body: pc.localDescription.sdp,
        });

        if (!res.ok) {
          throw new Error(`WHEP ${res.status}`);
        }

        const answerSdp = await res.text();
        if (cancelled) return;

        await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
      } catch {
        if (cancelled) return;
        setWebrtcLive(false);
        setStatusLabel('fallback');
        cleanupPc();
        retryTimer = setTimeout(() => {
          retryTimer = null;
          connectWebRtc();
        }, 2500);
      }
    };

    // Give Edge Agent ~1.5s to start pushing stream before first WHEP attempt
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connectWebRtc();
    }, 1500);

    return () => {
      cancelled = true;
      clearInterval(heartbeat);
      if (retryTimer) clearTimeout(retryTimer);
      cleanupPc();
      sendDemand('stop');
    };
  }, [cameraId]);

  return (
    <div className={`relative ${className} bg-black`}>
      {/* Instant JPEG preview underneath until WebRTC video locks on */}
      {!webrtcLive && (
        <LiveStreamPlayer
          cameraId={cameraId}
          cameraName={cameraName}
          ip={ip}
          channel={channel}
          objectFit="contain"
          className="w-full h-full select-none"
          intervalMs={1200}
        />
      )}

      {/* Real Smooth WebRTC Video Element */}
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        className={`w-full h-full object-contain ${webrtcLive ? 'block' : 'hidden'}`}
      />

      {/* Stream Mode Badge */}
      <div className="absolute bottom-4 right-4 z-20 pointer-events-none">
        {statusLabel === 'live' ? (
          <span className="inline-flex items-center gap-1.5 rounded bg-emerald-950/90 border border-emerald-500/40 px-2.5 py-1 text-[11px] font-mono font-bold text-emerald-300 shadow">
            <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
            LIVE WebRTC • بث فيديو متصل
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded bg-slate-950/85 border border-slate-700 px-2.5 py-1 text-[11px] font-mono text-slate-300 shadow">
            <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
            جاري تفعيل البث الحي المباشر (WebRTC)...
          </span>
        )}
      </div>
    </div>
  );
}
