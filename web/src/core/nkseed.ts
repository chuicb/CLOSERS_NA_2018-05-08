// NKSeed payload codec (port of tools/nkseed.py):
//   plain file --zlib--> compressed --NKSeed-CBC(PKCS#7)--> stored blob
//   stored blob --SEED-CBC--> unpad --XOR K_TABLE--> zlib stream
import { ROUND_KEYS, cbcDecrypt, cbcEncrypt, pkcs7Pad, pkcs7Unpad } from './seed.ts';
import { zlibInflate, zlibDeflate } from './deflate.ts';

// K_TABLE (dword_1D2E048): -2106799432, 1185073138, -1864615171 as u32 LE
export const K_TABLE = new Uint32Array([
  (-2106799432) >>> 0, 1185073138 >>> 0, (-1864615171) >>> 0,
]);
export const K_ENTRY = new Uint32Array([
  (-1399622946) >>> 0, (-2073448703) >>> 0, (-600218993) >>> 0,
]);
export const K_INDEX = new Uint32Array([
  (-1742230326) >>> 0, (-2109233506) >>> 0, (-548988469) >>> 0,
]);

export function xorCrypt(data: Uint8Array, key: Uint32Array = K_TABLE): Uint8Array {
  const out = new Uint8Array(data.length);
  const n = data.length;
  for (let off = 0; off < n; off += 4) {
    const rem = n - off;
    if (rem >= 4) {
      let w = ((data[off] << 24) | (data[off + 2] << 16) | (data[off + 1] << 8) | data[off + 3]) >>> 0;
      w = (w ^ key[(off >>> 2) % 3]) >>> 0;
      out[off] = w & 0xff;
      out[off + 1] = (w >>> 8) & 0xff;
      out[off + 2] = (w >>> 16) & 0xff;
      out[off + 3] = (w >>> 24) & 0xff;
    } else {
      const k = key[(off >>> 2) % 3];
      for (let j = 0; j < rem; j++) out[off + j] = data[off + j] ^ ((k >>> (8 * j)) & 0xff);
    }
  }
  return out;
}

// Inverse of xorCrypt: E(p)_j = p_{sigma(j)} ^ k_{sigma(j)} with sigma = (0 3)
export function xorEncrypt(data: Uint8Array, key: Uint32Array = K_TABLE): Uint8Array {
  const out = new Uint8Array(data.length);
  const n = data.length;
  for (let off = 0; off < n; off += 4) {
    const rem = n - off;
    if (rem >= 4) {
      const k = key[(off >>> 2) % 3];
      const k0 = k & 0xff, k1 = (k >>> 8) & 0xff, k2 = (k >>> 16) & 0xff, k3 = (k >>> 24) & 0xff;
      out[off] = data[off + 3] ^ k3;
      out[off + 1] = data[off + 1] ^ k1;
      out[off + 2] = data[off + 2] ^ k2;
      out[off + 3] = data[off] ^ k0;
    } else {
      const k = key[(off >>> 2) % 3];
      for (let j = 0; j < rem; j++) out[off + j] = data[off + j] ^ ((k >>> (8 * j)) & 0xff);
    }
  }
  return out;
}

export function decodePayload(blob: Uint8Array): Uint8Array {
  if (blob.length % 16) throw new Error('NKSeed blob length is not a multiple of 16');
  const plain = pkcs7Unpad(cbcDecrypt(blob, undefined, ROUND_KEYS));
  return zlibInflate(xorCrypt(plain));
}

export function encodePayload(raw: Uint8Array): Uint8Array {
  const comp = zlibDeflate(raw, 9);
  const padded = pkcs7Pad(xorEncrypt(comp));
  return cbcEncrypt(padded, undefined, ROUND_KEYS);
}
