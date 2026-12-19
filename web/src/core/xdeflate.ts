// Pure TS raw-DEFLATE inflater for the .X container's non-standard chunks
// (port of tools/xdeflate.py). Supports:
//   - preset window (32 KiB dictionary from previously emitted data)
//   - non-standard stored block with LEN only (no NLEN)
//   - missing final block marker / off-by-one outputs
// It is NOT a general DEFLATE encoder; it is only used as a fallback when
// zlib's native raw-inflate rejects a chunk.

const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CLORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

class BitReader {
  d: Uint8Array;
  bit: number;
  constructor(data: Uint8Array, pos = 0) {
    this.d = data;
    this.bit = pos * 8;
  }
  bits(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const byte = this.bit >> 3;
      if (byte >= this.d.length) throw new Error('eof at bit ' + this.bit);
      v |= ((this.d[byte] >> (this.bit & 7)) & 1) << i;
      this.bit++;
    }
    return v;
  }
  align(): void {
    this.bit = (this.bit + 7) & ~7;
  }
  bytes(n: number): Uint8Array {
    const b = this.bit >> 3;
    if (b + n > this.d.length) throw new Error('eof for stored block');
    this.bit += n * 8;
    return this.d.subarray(b, b + n);
  }
}

interface Huff {
  map: Map<number, number>;
  maxlen: number;
}

function buildHuff(lengths: number[]): Huff {
  let maxlen = 0;
  for (const l of lengths) if (l > maxlen) maxlen = l;
  const blCount = new Array(maxlen + 1).fill(0);
  for (const l of lengths) if (l) blCount[l]++;
  let code = 0;
  const nextCode = new Array(maxlen + 2).fill(0);
  for (let b = 1; b <= maxlen; b++) {
    code = (code + blCount[b - 1]) << 1;
    nextCode[b] = code;
  }
  const map = new Map<number, number>();
  for (let sym = 0; sym < lengths.length; sym++) {
    const l = lengths[sym];
    if (l) {
      map.set((nextCode[l] << 5) | l, sym);
      nextCode[l]++;
    }
  }
  return { map, maxlen };
}

function decodeSym(br: BitReader, h: Huff): number {
  let code = 0;
  for (let l = 1; l <= h.maxlen; l++) {
    code = (code << 1) | br.bits(1);
    const t = h.map.get((code << 5) | l);
    if (t !== undefined) return t;
  }
  throw new Error('bad huffman code');
}

export interface InflateResult {
  out: Uint8Array;
  consumed: number;
  blocks: [number, number, number, string][];
}

export function inflateRawCustom(data: Uint8Array, window: Uint8Array = new Uint8Array(0), maxOut = 20_000_000): InflateResult {
  const br = new BitReader(data);
  const wlen = window.length;
  let out = new Uint8Array(Math.max(1, wlen + Math.min(65536, data.length * 4)));
  out.set(window, 0);
  let olen = wlen;
  const blocks: [number, number, number, string][] = [];
  const grow = (need: number) => {
    if (olen + need <= out.length) return;
    let n = out.length * 2;
    while (n < olen + need) n *= 2;
    const n2 = new Uint8Array(n);
    n2.set(out.subarray(0, olen));
    out = n2;
  };
  const pushByte = (b: number) => {
    grow(1);
    out[olen++] = b;
  };
  while (true) {
    const startBit = br.bit;
    const final = br.bits(1);
    const btype = br.bits(2);
    if (btype === 0) {
      br.align();
      let stored: Uint8Array;
      try {
        const hdr = br.bytes(4);
        const ln = hdr[0] | (hdr[1] << 8);
        const nln = hdr[2] | (hdr[3] << 8);
        if ((ln ^ 0xffff) !== nln) {
          // non-standard stored block: LEN only, no NLEN
          br.bit -= 32;
          const hdr2 = br.bytes(2);
          const ln2 = hdr2[0] | (hdr2[1] << 8);
          stored = br.bytes(ln2);
          blocks.push([startBit, final, btype, 'stored-noNLEN ' + ln2]);
        } else {
          stored = br.bytes(ln);
          blocks.push([startBit, final, btype, 'stored ' + ln]);
        }
        grow(stored.length);
        out.set(stored, olen);
        olen += stored.length;
      } catch (e) {
        if (!final) throw e;
        // tolerate a truncated final block marker
        blocks.push([startBit, final, btype, 'stored-eof']);
        break;
      }
      if (final) break;
      continue;
    }
    let litLen: number[];
    let distLen: number[];
    if (btype === 1) {
      litLen = [...new Array(144).fill(8), ...new Array(112).fill(9), ...new Array(24).fill(7), ...new Array(8).fill(8)];
      distLen = new Array(30).fill(5);
    } else if (btype === 2) {
      const hlit = br.bits(5) + 257;
      const hdist = br.bits(5) + 1;
      const hclen = br.bits(4) + 4;
      const cl = new Array(19).fill(0);
      for (let i = 0; i < hclen; i++) cl[CLORDER[i]] = br.bits(3);
      const clh = buildHuff(cl);
      const lens: number[] = [];
      while (lens.length < hlit + hdist) {
        const s = decodeSym(br, clh);
        if (s < 16) lens.push(s);
        else if (s === 16) {
          const rep = 3 + br.bits(2);
          const last = lens[lens.length - 1];
          for (let i = 0; i < rep; i++) lens.push(last);
        } else if (s === 17) {
          const rep = 3 + br.bits(3);
          for (let i = 0; i < rep; i++) lens.push(0);
        } else {
          const rep = 11 + br.bits(7);
          for (let i = 0; i < rep; i++) lens.push(0);
        }
      }
      litLen = lens.slice(0, hlit);
      distLen = lens.slice(hlit, hlit + hdist);
    } else {
      throw new Error('invalid block type 3 at bit ' + startBit);
    }
    const lh = buildHuff(litLen);
    while (distLen.length < 32) distLen.push(0);
    const dh = buildHuff(distLen);
    while (true) {
      const s = decodeSym(br, lh);
      if (s < 256) {
        pushByte(s);
      } else if (s === 256) {
        break;
      } else {
        const si = s - 257;
        const length = LBASE[si] + br.bits(LEXT[si]);
        const ds = decodeSym(br, dh);
        const dist = DBASE[ds] + br.bits(DEXT[ds]);
        if (dist > olen) throw new Error(`distance too far: ${dist} > out ${olen}`);
        grow(length);
        for (let i = 0; i < length; i++) {
          out[olen] = out[olen - dist];
          olen++;
        }
      }
      if (olen > maxOut) throw new Error('max_out');
    }
    blocks.push([startBit, final, btype, 'huff -> ' + olen]);
    if (final) break;
  }
  return { out: out.slice(wlen, olen), consumed: (br.bit + 7) >> 3, blocks };
}
