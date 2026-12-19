// Closers .X mesh container decoder — port of tools/xmesh.py.
//   A. bzip container: "xof 0303bzip0032" + u32 total + chunks {out,in,"CK",raw deflate}
//   P. plain DirectX:  "xof 0303txt 0032" or "xof 0303bin 0032" (uncompressed)
//   C. zlib wrapper:   zlib(payload) — payload may be txt / bzip / bin
import { inflateRawSync } from 'node:zlib';
import { inflateRawCustom } from './xdeflate.ts';
import { zlibInflate } from './deflate.ts';

export const MAGIC = new TextEncoder().encode('xof 0303bzip0032');
const CHUNK_MAGIC = 0x4b43;

function isMagic(b: Uint8Array): boolean {
  if (b.length < 16) return false;
  for (let i = 0; i < 16; i++) if (b[i] !== MAGIC[i]) return false;
  return true;
}

export function unpackBzip(data: Uint8Array): Uint8Array {
  if (!isMagic(data)) throw new Error('not a .X bzip container');
  const total = (data[16] | (data[17] << 8) | (data[18] << 16) | (data[19] << 24)) >>> 0;
  let pos = 20;
  const n = data.length;
  let out = new Uint8Array(Math.min(total, 1 << 20));
  let olen = 0;
  const append = (r: Uint8Array) => {
    if (olen + r.length > out.length) {
      let sz = Math.max(out.length * 2, olen + r.length);
      const n2 = new Uint8Array(sz);
      n2.set(out.subarray(0, olen));
      out = n2;
    }
    out.set(r, olen);
    olen += r.length;
  };
  while (pos + 6 <= n && olen + 16 < total) {
    const outLen = data[pos] | (data[pos + 1] << 8);
    const inLen = data[pos + 2] | (data[pos + 3] << 8);
    const magic = data[pos + 4] | (data[pos + 5] << 8);
    if (magic !== CHUNK_MAGIC) throw new Error(`bad chunk magic ${magic.toString(16)} at ${pos}`);
    const clen = inLen - 2;
    pos += 6;
    if (pos + clen > n) throw new Error(`truncated chunk at ${pos}`);
    const cd = data.subarray(pos, pos + clen);
    const zdict = olen ? out.slice(Math.max(0, olen - 32768), olen) : undefined;
    let r: Uint8Array | null = null;
    try {
      const dec = inflateRawSync(cd, zdict ? { dictionary: zdict } : {});
      if (dec.length === outLen || dec.length === outLen - 1) r = new Uint8Array(dec);
    } catch {
      r = null;
    }
    if (r === null) {
      // fallback: custom raw inflate (handles no-NLEN stored blocks etc.)
      try {
        const res = inflateRawCustom(cd, zdict ?? new Uint8Array(0));
        if (res.out.length === outLen || res.out.length === outLen - 1) r = res.out;
        else if (res.out.length > 0) r = res.out;
      } catch (e2) {
        // last resort: accept short output if total accounting permits
        throw new Error('chunk inflate failed: ' + String(e2));
      }
    }
    if (r === null) throw new Error('chunk inflate failed');
    append(r);
    pos += clen;
  }
  if (olen + 16 !== total && olen + 16 !== total - 1) {
    throw new Error(`total mismatch: inflated ${olen} declared ${total - 16}`);
  }
  return out.slice(0, olen);
}

export type XKind = 'bzip-binary' | 'plain' | 'zlib-bzip-binary' | 'zlib-txt' | 'zlib-bin';

export function unpackAny(blob: Uint8Array): [XKind | string, Uint8Array] {
  if (isMagic(blob)) return ['bzip-binary', unpackBzip(blob)];
  if (blob[0] === 0x78 && blob[1] === 0x9c) {
    let raw: Uint8Array;
    try {
      raw = zlibInflate(blob);
    } catch (e) {
      throw new Error('zlib inflate failed: ' + String(e));
    }
    if (isMagic(raw)) return ['zlib-bzip-binary', unpackBzip(raw)];
    const banner = new TextDecoder('latin1').decode(raw.subarray(0, 16)).replace(/\0+$/, '');
    return ['zlib-' + banner.trim(), raw];
  }
  if (blob.length >= 4 && blob[0] === 0x78 && blob[1] === 0x6f && blob[2] === 0x66 && blob[3] === 0x20) {
    return ['plain', blob];
  }
  throw new Error('unknown .X container: ' + Array.from(blob.subarray(0, 16)).map((x) => x.toString(16).padStart(2, '0')).join(' '));
}
