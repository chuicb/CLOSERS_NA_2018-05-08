// KISA SEED block cipher as implemented in CW.EXE ("NKSeed").
// Port of tools/seed/__init__.py — fixed key, CBC mode, PKCS#7 padding.
import { S0, S1, S2, S3 } from './sboxes.ts';

export const ROUND_KEYS = new Uint32Array([
  0xe9caa73b, 0xd3ceb641, 0x7365e2b2, 0xd0f86b0b,
  0x2814f638, 0x9a9966aa, 0xe949c502, 0xd93f7746,
  0xfd2c9efe, 0xc6cae652, 0x30c0b60a, 0xd942f3d4,
  0x4e783d0d, 0x05bd459a, 0xdb82064f, 0x9c1eb9b2,
  0x2a3133e7, 0x7f66bbc9, 0x7e82b77b, 0x2fead558,
  0xee88a4b7, 0x4b605022, 0x45b8fe62, 0xc6bb1d3f,
  0xa8aa19b8, 0x58cf47ab, 0x6a310d1c, 0xc194f36a,
  0x2be3bb77, 0x8d0e9a09, 0x0f1e2c03, 0x2d9ae628,
]);

const IV = Uint8Array.from(Buffer.from('29aacc72ca7d932a312261242591bae2', 'hex'));

function G(x: number): number {
  return (S0[x & 0xff] ^ S1[(x >>> 8) & 0xff] ^ S2[(x >>> 16) & 0xff] ^ S3[(x >>> 24) & 0xff]) >>> 0;
}

function F(x0: number, x1: number, k0: number, k1: number): [number, number] {
  let t0 = (x0 ^ k0) >>> 0;
  let t1 = G((x1 ^ k1 ^ t0) >>> 0);
  t0 = G((t0 + t1) >>> 0);
  t1 = G((t1 + t0) >>> 0);
  t0 = (t0 + t1) >>> 0;
  return [t0, t1];
}

function readBE32(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function writeBE32(b: Uint8Array, o: number, v: number): void {
  b[o] = (v >>> 24) & 0xff;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
}

export function decryptBlock(block: Uint8Array, out: Uint8Array, rk: Uint32Array = ROUND_KEYS): void {
  let y0 = readBE32(block, 0), y1 = readBE32(block, 4), y2 = readBE32(block, 8), y3 = readBE32(block, 12);
  let x0 = y2, x1 = y3, x2 = y0, x3 = y1;
  for (let i = 14; i >= 0; i -= 2) {
    let [t0, t1] = F(x0, x1, rk[2 * i + 2], rk[2 * i + 3]);
    x2 = (x2 ^ t0) >>> 0; x3 = (x3 ^ t1) >>> 0;
    [t0, t1] = F(x2, x3, rk[2 * i], rk[2 * i + 1]);
    x0 = (x0 ^ t0) >>> 0; x1 = (x1 ^ t1) >>> 0;
  }
  writeBE32(out, 0, x0); writeBE32(out, 4, x1); writeBE32(out, 8, x2); writeBE32(out, 12, x3);
}

export function encryptBlock(block: Uint8Array, out: Uint8Array, rk: Uint32Array = ROUND_KEYS): void {
  let x0 = readBE32(block, 0), x1 = readBE32(block, 4), x2 = readBE32(block, 8), x3 = readBE32(block, 12);
  for (let i = 0; i < 16; i += 2) {
    let [t0, t1] = F(x2, x3, rk[2 * i], rk[2 * i + 1]);
    x0 = (x0 ^ t0) >>> 0; x1 = (x1 ^ t1) >>> 0;
    [t0, t1] = F(x0, x1, rk[2 * i + 2], rk[2 * i + 3]);
    x2 = (x2 ^ t0) >>> 0; x3 = (x3 ^ t1) >>> 0;
  }
  // CW.EXE writes the two halves swapped relative to RFC 4269
  writeBE32(out, 0, x2); writeBE32(out, 4, x3); writeBE32(out, 8, x0); writeBE32(out, 12, x1);
}

export function cbcDecrypt(ct: Uint8Array, iv: Uint8Array = IV, rk: Uint32Array = ROUND_KEYS): Uint8Array {
  if (ct.length % 16) throw new Error('ciphertext must be a multiple of 16 bytes');
  const out = new Uint8Array(ct.length);
  const tmp = new Uint8Array(16);
  let prev = iv;
  for (let i = 0; i < ct.length; i += 16) {
    const block = ct.subarray(i, i + 16);
    decryptBlock(block, tmp, rk);
    for (let j = 0; j < 16; j++) out[i + j] = tmp[j] ^ prev[j];
    prev = block;
  }
  return out;
}

export function cbcEncrypt(data: Uint8Array, iv: Uint8Array = IV, rk: Uint32Array = ROUND_KEYS): Uint8Array {
  if (data.length % 16) throw new Error('data must be a multiple of 16 bytes');
  const out = new Uint8Array(data.length);
  const tmp = new Uint8Array(16);
  const prev = new Uint8Array(16);
  prev.set(iv);
  for (let i = 0; i < data.length; i += 16) {
    for (let j = 0; j < 16; j++) tmp[j] = data[i + j] ^ prev[j];
    encryptBlock(tmp, out.subarray(i, i + 16), rk);
    prev.set(out.subarray(i, i + 16));
  }
  return out;
}

export function pkcs7Unpad(data: Uint8Array, block = 16): Uint8Array {
  if (!data.length) return data;
  const n = data[data.length - 1];
  if (n < 1 || n > block) return data;
  for (let i = data.length - n; i < data.length; i++) if (data[i] !== n) return data;
  return data.subarray(0, data.length - n);
}

export function pkcs7Pad(data: Uint8Array, block = 16): Uint8Array {
  const n = block - (data.length % block);
  const out = new Uint8Array(data.length + n);
  out.set(data);
  out.fill(n, data.length);
  return out;
}
