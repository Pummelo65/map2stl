// GET /api/hh-dgm?range=from-to — a Cloudflare Pages Function: hands the app a byte range of
// Hamburg's terrain archive (functions/_lib/hh-dgm.ts), for the ground under its official
// buildings. The archive is a snapshot, so each range is kept in the edge cache.

import { hhDgmRange } from '../_lib/hh-dgm';

interface Context {
  request: Request;
  waitUntil(promise: Promise<unknown>): void;
}

// The runtime's cache, beyond what the DOM's types know.
const edgeCache = (caches as unknown as { default: Cache }).default;

export const onRequestGet = ({ request, waitUntil }: Context) => hhDgmRange(request, { cache: edgeCache, waitUntil });
