import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Shared in-memory demand registry: cameraId -> expiresAt (ms)
const globalStore = globalThis as unknown as {
  __saqrLiveDemand?: Map<string, number>;
};
const liveDemand: Map<string, number> =
  globalStore.__saqrLiveDemand ?? (globalStore.__saqrLiveDemand = new Map());

const DEMAND_TTL_MS = 35_000;

function pruneExpired() {
  const now = Date.now();
  liveDemand.forEach((exp, camId) => {
    if (exp <= now) {
      liveDemand.delete(camId);
    }
  });
}

/**
 * GET /api/cameras/live-stream
 * Polled by Windows Edge Agents to know which cameras are currently being watched live.
 */
export async function GET(req: NextRequest) {
  pruneExpired();
  const hostHeader = req.headers.get('host') || 'smartoperation.tech';
  const defaultHost = hostHeader.split(':')[0];
  const rtspPushHost = process.env.MEDIAMTX_RTSP_HOST || defaultHost;
  const rtspPushPort = parseInt(process.env.MEDIAMTX_RTSP_PORT || '8554', 10);

  return NextResponse.json({
    success: true,
    activeCameraIds: Array.from(liveDemand.keys()),
    rtspPushHost,
    rtspPushPort,
  });
}

/**
 * POST /api/cameras/live-stream
 * Called by the browser when opening/keeping-alive/closing a camera live modal.
 * Body: { cameraId: string, action?: 'start' | 'stop' }
 */
export async function POST(req: NextRequest) {
  pruneExpired();
  try {
    const body = await req.json();
    const cameraId = String(body?.cameraId || '').trim();
    const action = body?.action === 'stop' ? 'stop' : 'start';

    if (!cameraId || !/^[a-zA-Z0-9_-]{4,80}$/.test(cameraId)) {
      return NextResponse.json({ success: false, error: 'Invalid cameraId' }, { status: 400 });
    }

    if (action === 'stop') {
      liveDemand.delete(cameraId);
    } else {
      liveDemand.set(cameraId, Date.now() + DEMAND_TTL_MS);
    }

    return NextResponse.json({
      success: true,
      cameraId,
      action,
      activeCameraIds: Array.from(liveDemand.keys()),
    });
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid request body' }, { status: 400 });
  }
}
