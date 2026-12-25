// A byte range of Hamburg's terrain archive, handed to the app. The city publishes its ground
// (DGM1, a height every metre) as 880 GeoTIFF squares in one 1.3 GB zip, on a host that sends
// no cross-origin permission: a page can't read it. All the app needs is a range at a time (the
// zip's directory at its end, then a square), so that's what this passes on: the request's
// `range`, as HTTP's (`123-456`, or `-456` for the last 456 bytes), and the archive's answer
// with the range said in `Content-Range` (so the app learns the archive's length).
//
// Shared by the site's function (functions/api/hh-dgm.ts) and the dev server (vite.config.ts).
// Nothing else goes through: one fixed address, at most MAX_RANGE bytes a request.

export const ARCHIVE = 'https://archiv.transparenz.hamburg.de/hmbtgarchive/HMDK/dgm1_hh_2022-04-30_243830_snap_2.zip';
// A square is at most 2.6 MB.
export const MAX_RANGE = 4_000_000;
const TIMEOUT_MS = 60_000;

export async function hhDgmRange(
  request: Request,
  { cache, waitUntil }: { cache?: Cache; waitUntil?: (work: Promise<unknown>) => void } = {},
): Promise<Response> {
  // The archive is a snapshot that doesn't change: the browser may keep what it got for good.
  const headers: Record<string, string> = { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' };
  const range = new URL(request.url).searchParams.get('range') ?? '';
  const match = /^(\d*)-(\d+)$/.exec(range);
  // A suffix range (-n: the last n bytes) counts from 0, for the length's sake.
  const [from, to] = match ? [Number(match[1] || 0), Number(match[2])] : [NaN, NaN];
  if (!(to >= from && to - from < MAX_RANGE)) {
    return new Response(`A byte range of at most ${MAX_RANGE} bytes: ?range=from-to (or -n for the last n bytes).`, { status: 400, headers });
  }
  // The edge cache keeps what was handed over (the key: this request's range).
  const key = new Request(`${new URL(request.url).origin}/api/hh-dgm?range=${range}`, { method: 'GET' });
  const had = await cache?.match(key);
  if (had) return had;
  const archive = await fetch(ARCHIVE, { headers: { Range: `bytes=${range}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (archive.status !== 206) return new Response(`The city's archive answered ${archive.status}.`, { status: 502, headers });
  const response = new Response(archive.body, {
    status: 200,
    headers: { ...headers, 'content-type': 'application/octet-stream', 'content-range': archive.headers.get('content-range') ?? '' },
  });
  if (cache) waitUntil?.(cache.put(key, response.clone()));
  return response;
}
