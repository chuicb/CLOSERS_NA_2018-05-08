// Closers .XMD animation container decoder — port of tools/xmd.py.
// Header variants:
//   modern: varint 17 + ASCII "CLOSERS_XMD_0001\0" + u32 + u32
//   legacy: u32 tag (<= 0x100000) followed by a stream;
//           keys carry only a 40-byte stream (no 28-byte stream)
// Wire varint: LE 7-bit groups, FINAL byte has bit 7 SET (reverse of LEB128).
// String: varint BYTE length + UTF-16LE.

export class XmdError extends Error {}

export class Reader {
  b: Uint8Array;
  p = 0;
  constructor(buf: Uint8Array) {
    this.b = buf;
  }
  u8(): number {
    if (this.p >= this.b.length) throw new XmdError('eof at ' + this.p);
    return this.b[this.p++];
  }
  take(n: number): Uint8Array {
    if (this.p + n > this.b.length) throw new XmdError(`eof at ${this.p} (+${n})`);
    const v = this.b.subarray(this.p, this.p + n);
    this.p += n;
    return v;
  }
  u32(): number {
    const b = this.take(4);
    return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
  }
  f32(): number {
    const b = this.take(4);
    return readF32(b, 0);
  }
  varint(): number {
    let v = 0;
    let sh = 0;
    for (;;) {
      const c = this.u8();
      v |= (c & 0x7f) << sh;
      sh += 7;
      if (c & 0x80) return v >>> 0;
      if (sh > 35) throw new XmdError('varint too long at ' + this.p);
    }
  }
  wstring(): string {
    const n = this.varint();
    if (n === 0) return '';
    const b = this.take(n);
    let s = new TextDecoder('utf-16le').decode(b.subarray(0, n & ~1));
    if (n & 1) s += String.fromCharCode(b[n - 1]);
    return s.replace(/\0+$/, '');
  }
  astring(): string {
    const n = this.varint();
    if (!n) return '';
    return new TextDecoder('latin1').decode(this.take(n)).replace(/\0+$/, '');
  }
  rawlist(itemSize: number): Uint8Array[] {
    const n = this.varint();
    const out: Uint8Array[] = [];
    for (let i = 0; i < n; i++) out.push(this.take(itemSize));
    return out;
  }
}

const dv = new DataView(new ArrayBuffer(4));
function readF32(b: Uint8Array, o: number): number {
  dv.setUint8(0, b[o]); dv.setUint8(1, b[o + 1]); dv.setUint8(2, b[o + 2]); dv.setUint8(3, b[o + 3]);
  return dv.getFloat32(0, true);
}
function f40(b: Uint8Array): number[] {
  const out = new Array<number>(10);
  for (let i = 0; i < 10; i++) out[i] = readF32(b, i * 4);
  return out;
}
function f28(b: Uint8Array): number[] {
  const out = new Array<number>(7);
  for (let i = 0; i < 7; i++) out[i] = readF32(b, i * 4);
  return out;
}

export interface XmdKey {
  time_u32: number;
  time: number;
  v40: { floats: number[] }[];
  v28: { floats: number[] }[];
}
export interface XmdSet {
  name_a: string;
  name_b: string;
  value_u32: number;
  value_f32: number;
  flag: number;
  vec40: { floats: number[] }[];
  vec20: XmdKey[];
  legacy_keys: boolean;
}
export interface XmdFile {
  format: 'xmd' | 'x';
  raw_size?: number;
  header?: { format: 'CLOSERS_XMD_0001' | 'legacy'; u32?: number[]; tag?: number };
  sets?: XmdSet[];
  consumed?: number;
  size?: number;
}

function bytesToF32(u: number): number {
  dv.setUint32(0, u >>> 0, true);
  return dv.getFloat32(0, true);
}

export function parseXmd(raw: Uint8Array): XmdFile {
  const r = new Reader(raw);
  const first = raw[0];
  const isX = (raw.length >= 16 && new TextDecoder('latin1').decode(raw.subarray(0, 16)) === 'xof 0303txt 0032')
    || (raw[0] === 0x1f && raw[1] === 0x00)
    || (raw[0] === 0x78 && raw[1] === 0x6f && raw[2] === 0x66 && raw[3] === 0x20);
  if (isX) return { format: 'x', raw_size: raw.length };
  let header: XmdFile['header'];
  if (first === 0x91 || first === 0x90) {
    const magic = r.astring();
    if (magic !== 'CLOSERS_XMD_0001') throw new XmdError('bad magic ' + JSON.stringify(magic));
    const a = r.u32();
    const b = r.u32();
    header = { format: 'CLOSERS_XMD_0001', u32: [a, b] };
  } else {
    const tag = (raw[0] | (raw[1] << 8) | (raw[2] << 16) | (raw[3] << 24)) >>> 0;
    if (tag > 0x100000 || (raw[4] & 0x80) === 0) throw new XmdError('unknown XMD header');
    r.p = 4;
    header = { format: 'legacy', tag };
  }
  const nset = r.varint();
  const sets: XmdSet[] = [];
  const legacyKeys = header.format === 'legacy';
  for (let si = 0; si < nset; si++) {
    const name_a = r.wstring();
    const name_b = r.wstring();
    const v = r.u32();
    const flag = r.u8();
    const vec40 = r.rawlist(40).map((x) => ({ floats: f40(x) }));
    const n20 = r.varint();
    const vec20: XmdKey[] = [];
    for (let ki = 0; ki < n20; ki++) {
      const u = r.u32();
      const v40 = r.rawlist(40).map((x) => ({ floats: f40(x) }));
      const v28 = legacyKeys ? [] : r.rawlist(28).map((x) => ({ floats: f28(x) }));
      vec20.push({ time_u32: u, time: bytesToF32(u), v40, v28 });
    }
    sets.push({ name_a, name_b, value_u32: v, value_f32: bytesToF32(v), flag, vec40, vec20, legacy_keys: legacyKeys });
  }
  return { format: 'xmd', header, sets, consumed: r.p, size: raw.length };
}
