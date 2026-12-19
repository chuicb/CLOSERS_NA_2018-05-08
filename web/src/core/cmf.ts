// Closers CMF ("COMBINE FILE ver. 1.0") container reader — port of tools/cmf.py.
import { readFileSync } from 'node:fs';
import { K_ENTRY, decodePayload, xorCrypt } from './nkseed.ts';
import { zlibInflate } from './deflate.ts';

export { K_TABLE, K_ENTRY, K_INDEX, xorCrypt } from './nkseed.ts';

function rot(c0: number, c1: number, c2: number, c3: number): number {
  return ((c0 << 24) | (c2 << 16) | (c1 << 8) | c3) >>> 0;
}

export function decEntry(raw: Uint8Array): Uint8Array {
  const out = new Uint8Array(528);
  for (let off = 0; off < 528; off += 4) {
    const v = (rot(raw[off], raw[off + 1], raw[off + 2], raw[off + 3]) ^ K_ENTRY[(off >>> 2) % 3]) >>> 0;
    out[off] = v & 0xff; out[off + 1] = (v >>> 8) & 0xff;
    out[off + 2] = (v >>> 16) & 0xff; out[off + 3] = (v >>> 24) & 0xff;
  }
  return out;
}

export function encEntry(plain: Uint8Array): Uint8Array {
  const out = new Uint8Array(528);
  for (let off = 0; off < 528; off += 4) {
    const w = ((plain[off] | (plain[off + 1] << 8) | (plain[off + 2] << 16) | (plain[off + 3] << 24)) ^ K_ENTRY[(off >>> 2) % 3]) >>> 0;
    out[off] = (w >>> 24) & 255; out[off + 1] = (w >>> 8) & 255;
    out[off + 2] = (w >>> 16) & 255; out[off + 3] = w & 255;
  }
  return out;
}

export function decU32(b: Uint8Array, o = 0): number {
  return (rot(b[o], b[o + 1], b[o + 2], b[o + 3]) ^ K_ENTRY[0]) >>> 0;
}

export function decU32From4(b: Uint8Array): number { return decU32(b, 0); }

export function decodeWstr(b: Uint8Array): string {
  let end = 0;
  while (end + 1 < b.length) {
    if (b[end] === 0 && b[end + 1] === 0) break;
    end += 2;
  }
  return new TextDecoder('utf-16le').decode(b.subarray(0, end));
}

export interface Entry {
  name: string;
  rawSize: number;
  compSize: number;
  offset: number;
  compressed: number;
}

export interface DatFile {
  path: string;
  entries: Entry[];
  payloadStart: number;
  raw: Uint8Array;
}

const u32le = (b: Uint8Array, o: number) =>
  (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

export function parseDatBuffer(path: string, raw: Uint8Array): DatFile {
  const cnt = decU32(raw, 100);
  let pos = 104;
  const entries: Entry[] = [];
  for (let i = 0; i < cnt; i++) {
    const d = decEntry(raw.subarray(pos, pos + 528));
    pos += 528;
    entries.push({
      name: decodeWstr(d.subarray(0, 510)),
      rawSize: u32le(d, 512),
      compSize: u32le(d, 516),
      offset: u32le(d, 520),
      compressed: d[524],
    });
  }
  return { path, entries, payloadStart: pos, raw };
}

export function parseDat(path: string): DatFile {
  return parseDatBuffer(path, new Uint8Array(readFileSync(path)));
}

export function entryBlob(d: DatFile, e: Entry): Uint8Array {
  // flag=0 entries are stored raw; their stored length is rawSize
  const ln = e.compressed ? e.compSize : e.rawSize;
  const start = d.payloadStart + e.offset;
  return d.raw.subarray(start, start + ln);
}

export function readEntry(d: DatFile, e: Entry): Uint8Array {
  const b = entryBlob(d, e);
  if (!e.compressed) return b;
  try {
    return zlibInflate(b);
  } catch {
    return decodePayload(b);
  }
}

export function isScriptPackPath(path: string): boolean {
  const u = path.toUpperCase();
  return u.includes('SCRIPT_PACK') || u.includes('/SCRIPT/');
}
