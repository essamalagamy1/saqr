import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MEDIAMTX_WEBRTC_BASE = process.env.MEDIAMTX_WEBRTC_URL || 'http://127.0.0.1:8889';

/**
 * POST /api/cameras/whep/[cameraId]
 * Proxies WebRTC WHEP SDP Offer -> MediaMTX -> SDP Answer over HTTPS.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: { cameraId: string } }
) {
  const cameraId = String(params?.cameraId || '').trim();
  if (!cameraId || !/^[a-zA-Z0-9_-]{4,80}$/.test(cameraId)) {
    return NextResponse.json({ error: 'Invalid cameraId' }, { status: 400 });
  }

  try {
    const offerSdp = await req.text();
    const targetUrl = `${MEDIAMTX_WEBRTC_BASE}/cam_${cameraId}/whep`;

    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/sdp',
      },
      body: offerSdp,
      cache: 'no-store',
    });

    const answerBody = await res.text();
    const headers = new Headers();
    headers.set('Content-Type', res.headers.get('content-type') || 'application/sdp');
    const location = res.headers.get('location');
    if (location) headers.set('Location', location);

    return new NextResponse(answerBody, {
      status: res.status,
      headers,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: 'MediaMTX WebRTC server unavailable', details: err?.message },
      { status: 503 }
    );
  }
}
