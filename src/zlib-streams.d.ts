// zlib-streams ships without type declarations (1.5.0): what map2stl uses of it, the
// Deflate64 decoder of zip-range.ts.
declare module 'zlib-streams/zlib-streams.js' {
  // The WebAssembly module's exports, before any stream is made.
  export function setWasmExports(api: object): void;
  export class DecompressionStreamZlib extends TransformStream<Uint8Array, Uint8Array> {
    constructor(format: 'deflate' | 'deflate-raw' | 'gzip' | 'deflate64-raw');
  }
}
