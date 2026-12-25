// A zip archive on a server, read a byte range at a time: its directory, at the end, says where
// each file's data starts, so one file is had without the rest. For an archive far too big to
// fetch whole (Hamburg's terrain is 880 squares in one 1.3 GB zip; its detailed roofs are one
// CityGML file per square in five zips) where a range can be had.

export interface RangeSource {
  // The bytes of `range`, as HTTP's `from-to` (`-n`: the last n bytes), and the archive's length.
  read(range: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array<ArrayBuffer>; total: number }>;
  // The archive's length, where it can be had without reading; then the end is asked for
  // with a plain range (a "last n bytes" range makes a browser ask the server's permission
  // first, and not every server answers).
  length?(): Promise<number>;
}

// An archive any page may read (CORS): its ranges straight from HTTP. `signal` stops it;
// a request that takes longer than `timeoutMs` is given up.
export function httpRanges(url: string, signal?: AbortSignal, timeoutMs = 120_000): RangeSource {
  let known: Promise<number> | null = null;
  const length = () => {
    known ??= call(url, { method: 'HEAD' }, signal, timeoutMs).then((res) => Number(res.headers.get('content-length')));
    known.catch(() => (known = null));
    return known;
  };
  return {
    length,
    async read(range, signal2) {
      const res = await call(url, { headers: { Range: `bytes=${range}` } }, signal2 ?? signal, timeoutMs);
      if (res.status !== 206) throw new Error(`the archive answered ${res.status}`);
      // The length: said in the range's answer where the server shows it, else asked for.
      const total = Number(/\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1]) || (await length());
      return { bytes: new Uint8Array(await res.arrayBuffer()), total };
    },
  };
}

async function call(url: string, init: RequestInit, signal: AbortSignal | undefined, timeoutMs: number): Promise<Response> {
  const giveUp = new AbortController();
  signal?.addEventListener('abort', () => giveUp.abort(signal.reason), { once: true });
  const timer = setTimeout(() => giveUp.abort(new Error('the archive took too long')), timeoutMs);
  return fetch(url, { ...init, signal: giveUp.signal }).finally(() => clearTimeout(timer));
}

// A file packed with Deflate64 (zip's way number 9), which browsers' DecompressionStream
// can't read: zlib's own decoder, compiled to WebAssembly (zlib-streams), loaded once.
type Inflate64 = typeof import('zlib-streams/zlib-streams.js').DecompressionStreamZlib;
let inflate64: Promise<Inflate64> | null = null;
function deflate64(): Promise<Inflate64> {
  let p = inflate64;
  if (!p) {
    inflate64 = p = (async () => {
      const [{ setWasmExports, DecompressionStreamZlib }, { default: wasmUrl }] = await Promise.all([import('zlib-streams/zlib-streams.js'), import('zlib-streams/zlib-streams.wasm?url')]);
      setWasmExports((await WebAssembly.instantiate(await (await fetch(wasmUrl)).arrayBuffer())).instance.exports);
      return DecompressionStreamZlib;
    })();
    p.catch(() => {
      if (inflate64 === p) inflate64 = null;
    });
  }
  return p;
}

interface Entry {
  name: string;
  // 0: stored; 8: deflated; 9: Deflate64.
  method: number;
  packed: number;
  size: number;
  // Where the file's local header starts.
  header: number;
}

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number) => (u16(b, at) | (u16(b, at + 2) << 16)) >>> 0;

// A file's local header is 30 bytes, then its name again and an extra field (a few bytes, as
// a rule): the extra field is given this much room, so that the header and the data come in
// one range.
const LOCAL_EXTRA = 4096;

// The range holding a file's local header and its packed data: `header` is where the local
// header starts, as the archive's directory says (or a table read from it some time before).
export function entryRange(name: string, header: number, packed: number): string {
  return `${header}-${header + 30 + name.length + LOCAL_EXTRA + packed}`;
}

export class RemoteZip {
  private entries = new Map<string, Entry>();
  private constructor(private source: RangeSource) {}

  static async open(source: RangeSource): Promise<RemoteZip> {
    const zip = new RemoteZip(source);
    // The end record (22 bytes, then a comment of at most 64 KB) is at the very end.
    const size = source.length ? await source.length() : undefined;
    const { bytes: tail, total } = size ? await source.read(`${Math.max(0, size - 65_557)}-${size - 1}`) : await source.read('-65557');
    if (!Number.isInteger(total) || total <= 0) throw new Error("the archive's length wasn't said");
    let end = -1;
    for (let at = tail.length - 22; at >= 0; at--) {
      if (u32(tail, at) === 0x06054b50) {
        end = at;
        break;
      }
    }
    if (end < 0) throw new Error("it isn't a zip archive");
    const count = u16(tail, end + 10);
    const length = u32(tail, end + 12);
    const start = u32(tail, end + 16);
    if (count === 0xffff || length === 0xffffffff || start === 0xffffffff) throw new Error('a zip64 archive is more than this takes');
    // The directory: in the tail already, or a range of its own.
    const dir = start >= total - tail.length ? tail.subarray(start - (total - tail.length), start - (total - tail.length) + length) : (await source.read(`${start}-${start + length - 1}`)).bytes;
    for (let p = 0; p + 46 <= dir.length && zip.entries.size < count; ) {
      if (u32(dir, p) !== 0x02014b50) break;
      const nameLength = u16(dir, p + 28);
      const extraLength = u16(dir, p + 30);
      const commentLength = u16(dir, p + 32);
      const name = new TextDecoder().decode(dir.subarray(p + 46, p + 46 + nameLength));
      // A folder's entry is its name with a slash: no data.
      if (!name.endsWith('/')) zip.entries.set(name, { name, method: u16(dir, p + 10), packed: u32(dir, p + 20), size: u32(dir, p + 24), header: u32(dir, p + 42) });
      p += 46 + nameLength + extraLength + commentLength;
    }
    return zip;
  }

  // A file by its name (with the archive's path; a bare name matches any folder), unpacked;
  // null where the archive has none.
  async file(wanted: string, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer> | null> {
    const entry = this.entries.get(wanted) ?? [...this.entries.values()].find((e) => e.name.split('/').pop() === wanted);
    if (!entry) return null;
    // Its local header (30 bytes, the name again, and an extra field: a few bytes, as a
    // rule), then its data, in one range.
    const { bytes } = await this.source.read(entryRange(entry.name, entry.header, entry.packed), signal);
    return unpack(localEntry(bytes, entry.name, entry.packed), entry.method, entry.size);
  }
}

// A file's data in the bytes read from where its local header starts: 30 bytes, the name
// again, an extra field; then the packed data. Its name is checked, so a file is known to be
// the one expected (where its place was taken from the archive's directory some time before).
// ("The index": the directory, or a table read from it.)
export function localEntry(bytes: Uint8Array<ArrayBuffer>, name: string, packed: number): Uint8Array<ArrayBuffer> {
  if (u32(bytes, 0) !== 0x04034b50) throw new Error("the archive changed: a file isn't where its index says");
  const [n, x] = [u16(bytes, 26), u16(bytes, 28)];
  if (new TextDecoder().decode(bytes.subarray(30, 30 + n)) !== name) throw new Error("the archive isn't the one its index was read from");
  const data = 30 + n + x;
  if (data + packed > bytes.length) throw new Error("a file's data came short");
  return bytes.subarray(data, data + packed);
}

// A packed file's bytes, unpacked: stored, deflate, or Deflate64 (zip's ways 0, 8 and 9).
// `size` is how long the directory says the file is, where it is known: unpacked to another
// length, the file isn't the one expected.
export async function unpack(packed: Uint8Array<ArrayBuffer>, method: number, size?: number): Promise<Uint8Array<ArrayBuffer>> {
  if (method !== 0 && method !== 8 && method !== 9) throw new Error(`a file is packed the way number ${method}, which isn't taken`);
  let unpacked = packed;
  if (method !== 0) {
    const stream = method === 8 ? new DecompressionStream('deflate-raw') : new (await deflate64())('deflate64-raw');
    unpacked = new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(stream)).arrayBuffer());
  }
  if (size !== undefined && unpacked.length !== size) throw new Error(`a file unpacked to ${unpacked.length} bytes, not ${size}`);
  return unpacked;
}
