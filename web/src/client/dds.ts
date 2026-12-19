// Minimal DDS decoder for DXT1/DXT3/DXT5 textures (the formats used by the
// Closers DAT archives). Returns an ImageData-like {width,height,data} RGBA
// buffer that can be wrapped in a THREE.DataTexture.

export interface DdsImage { width: number; height: number; data: Uint8Array }

function rgb565(c: number, out: Uint8Array, o: number): void {
  const r = (c >> 11) & 0x1f, g = (c >> 5) & 0x3f, b = c & 0x1f;
  out[o] = (r << 3) | (r >> 2);
  out[o + 1] = (g << 2) | (g >> 4);
  out[o + 2] = (b << 3) | (b >> 2);
  out[o + 3] = 255;
}

function decodeDxt1Block(src: Uint8Array, sp: number, dst: Uint8Array, dp: number, stride: number, alpha: boolean): void {
  const c0 = src[sp] | (src[sp + 1] << 8);
  const c1 = src[sp + 2] | (src[sp + 3] << 8);
  const pal = new Uint8Array(16);
  rgb565(c0, pal, 0);
  rgb565(c1, pal, 4);
  if (c0 > c1 || !alpha) {
    for (let k = 0; k < 3; k++) {
      pal[8 + k] = (2 * pal[k] + pal[4 + k]) / 3;
      pal[12 + k] = (pal[k] + 2 * pal[4 + k]) / 3;
    }
    pal[11] = 255; pal[15] = 255;
  } else {
    for (let k = 0; k < 3; k++) {
      pal[8 + k] = (pal[k] + pal[4 + k]) >> 1;
      pal[12 + k] = 0; pal[13 + k] = 0; pal[14 + k] = 0;
    }
    pal[11] = 255; pal[15] = 0;
  }
  const bits = src[sp + 4] | (src[sp + 5] << 8) | (src[sp + 6] << 16) | (src[sp + 7] << 24);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const idx = (bits >>> (2 * (y * 4 + x))) & 3;
      const o = dp + y * stride + x * 4;
      dst[o] = pal[idx * 4];
      dst[o + 1] = pal[idx * 4 + 1];
      dst[o + 2] = pal[idx * 4 + 2];
      dst[o + 3] = pal[idx * 4 + 3];
    }
  }
}

function decodeDxt3Block(src: Uint8Array, sp: number, dst: Uint8Array, dp: number, stride: number): void {
  const c0 = src[sp + 8] | (src[sp + 9] << 8);
  const c1 = src[sp + 10] | (src[sp + 11] << 8);
  const pal = new Uint8Array(16);
  rgb565(c0, pal, 0); rgb565(c1, pal, 4);
  for (let k = 0; k < 3; k++) {
    pal[8 + k] = (2 * pal[k] + pal[4 + k]) / 3;
    pal[12 + k] = (pal[k] + 2 * pal[4 + k]) / 3;
  }
  pal[11] = 255; pal[15] = 255;
  const bits = src[sp + 12] | (src[sp + 13] << 8) | (src[sp + 14] << 16) | (src[sp + 15] << 24);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const idx = (bits >>> (2 * (y * 4 + x))) & 3;
      const o = dp + y * stride + x * 4;
      const a4 = (src[sp + ((y * 4 + x) >> 1)] >> (((y * 4 + x) & 1) * 4)) & 0xf;
      dst[o] = pal[idx * 4];
      dst[o + 1] = pal[idx * 4 + 1];
      dst[o + 2] = pal[idx * 4 + 2];
      dst[o + 3] = a4 * 17;
    }
  }
}

function decodeDxt5Block(src: Uint8Array, sp: number, dst: Uint8Array, dp: number, stride: number): void {
  const a0 = src[sp], a1 = src[sp + 1];
  const abits = BigInt(src[sp + 2]) | (BigInt(src[sp + 3]) << 8n) | (BigInt(src[sp + 4]) << 16n) |
    (BigInt(src[sp + 5]) << 24n) | (BigInt(src[sp + 6]) << 32n) | (BigInt(src[sp + 7]) << 40n);
  const alpha = new Uint8Array(8);
  alpha[0] = a0; alpha[1] = a1;
  if (a0 > a1) {
    for (let k = 1; k < 7; k++) alpha[1 + k] = Math.round(((7 - k) * a0 + k * a1) / 7);
  } else {
    for (let k = 1; k < 5; k++) alpha[1 + k] = Math.round(((5 - k) * a0 + k * a1) / 5);
    alpha[6] = 0; alpha[7] = 255;
  }
  const c0 = src[sp + 8] | (src[sp + 9] << 8);
  const c1 = src[sp + 10] | (src[sp + 11] << 8);
  const pal = new Uint8Array(16);
  rgb565(c0, pal, 0); rgb565(c1, pal, 4);
  for (let k = 0; k < 3; k++) {
    pal[8 + k] = (2 * pal[k] + pal[4 + k]) / 3;
    pal[12 + k] = (pal[k] + 2 * pal[4 + k]) / 3;
  }
  pal[11] = 255; pal[15] = 255;
  const bits = src[sp + 12] | (src[sp + 13] << 8) | (src[sp + 14] << 16) | (src[sp + 15] << 24);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const pi = y * 4 + x;
      const idx = (bits >>> (2 * pi)) & 3;
      const ai = Number((abits >> BigInt(3 * pi)) & 7n);
      const o = dp + y * stride + x * 4;
      dst[o] = pal[idx * 4];
      dst[o + 1] = pal[idx * 4 + 1];
      dst[o + 2] = pal[idx * 4 + 2];
      dst[o + 3] = alpha[ai];
    }
  }
}

export function decodeDds(buf: Uint8Array): DdsImage | null {
  if (buf.length < 128) return null;
  const magic = String.fromCharCode(buf[0], buf[1], buf[2], buf[3]);
  if (magic !== 'DDS ') return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const hdrSize = dv.getUint32(4, true);
  const height = dv.getUint32(12, true);
  const width = dv.getUint32(16, true);
  const fourcc = String.fromCharCode(buf[84], buf[85], buf[86], buf[87]);
  if (width === 0 || height === 0 || width > 8192 || height > 8192) return null;
  const data = new Uint8Array(width * height * 4);
  const stride = width * 4;
  let fmt: 'dxt1' | 'dxt3' | 'dxt5' | null = null;
  if (fourcc === 'DXT1') fmt = 'dxt1';
  else if (fourcc === 'DXT3') fmt = 'dxt3';
  else if (fourcc === 'DXT5') fmt = 'dxt5';
  if (!fmt) return null;
  const blockBytes = fmt === 'dxt1' ? 8 : 16;
  const bw = Math.ceil(width / 4), bh = Math.ceil(height / 4);
  let sp = 128;
  const tmp = new Uint8Array(16 * 4);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (sp + blockBytes > buf.length) break;
      tmp.fill(0);
      if (fmt === 'dxt1') decodeDxt1Block(buf, sp, tmp, 0, 16, false);
      else if (fmt === 'dxt3') decodeDxt3Block(buf, sp, tmp, 0, 16);
      else decodeDxt5Block(buf, sp, tmp, 0, 16);
      sp += blockBytes;
      for (let y = 0; y < 4; y++) {
        const py = by * 4 + y;
        if (py >= height) continue;
        for (let x = 0; x < 4; x++) {
          const px = bx * 4 + x;
          if (px >= width) continue;
          const si = (y * 4 + x) * 4;
          const di = py * stride + px * 4;
          data[di] = tmp[si]; data[di + 1] = tmp[si + 1]; data[di + 2] = tmp[si + 2]; data[di + 3] = tmp[si + 3];
        }
      }
    }
  }
  return { width, height, data };
}
