// Pure skinning math shared between the client viewer and the unit tests.
// All matrices are flat 16-float D3DX row-vector matrices: v' = v * M with the
// translation in elements 12..14.

export type Mat16 = Float32Array;

export const IDENT: Mat16 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export function mulRow(a: ArrayLike<number>, b: ArrayLike<number>, out?: Mat16): Mat16 {
  const r = out ?? new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      r[i * 4 + j] =
        a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j] + a[i * 4 + 3] * b[12 + j];
    }
  }
  return r;
}

// Key quat (x,y,z,w) -> column-vector R from the quat; the D3DX row-vector
// local matrix is R^T with the translation in the last row.
export function rowMatFromQuatPos(q: ArrayLike<number>, t: ArrayLike<number>): Mat16 {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const R = [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
  const m = new Float32Array(16);
  m[0] = R[0]; m[1] = R[3]; m[2] = R[6]; m[3] = 0;
  m[4] = R[1]; m[5] = R[4]; m[6] = R[7]; m[7] = 0;
  m[8] = R[2]; m[9] = R[5]; m[10] = R[8]; m[11] = 0;
  m[12] = t[0]; m[13] = t[1]; m[14] = t[2]; m[15] = 1;
  return m;
}

// Sample an animation clip for one bone track at `time` (seconds).
// `tracks` layout: [key][bone][qx,qy,qz,qw,tx,ty,tz].
export function sampleClip(
  times: ArrayLike<number>,
  tracks: ArrayLike<number>,
  nkeys: number,
  nbones: number,
  track: number,
  time: number,
  outQ: Float32Array,
  outT: Float32Array,
): void {
  const n = nkeys;
  let k0 = 0;
  while (k0 + 1 < n && times[k0 + 1] <= time) k0++;
  const k1 = Math.min(n - 1, k0 + 1);
  let a = 0;
  if (n > 1 && times[k1] > times[k0]) a = Math.min(1, Math.max(0, (time - times[k0]) / (times[k1] - times[k0])));
  const o0 = (k0 * nbones + track) * 7;
  const o1 = (k1 * nbones + track) * 7;
  let qx1 = tracks[o1], qy1 = tracks[o1 + 1], qz1 = tracks[o1 + 2], qw1 = tracks[o1 + 3];
  if (tracks[o0] * qx1 + tracks[o0 + 1] * qy1 + tracks[o0 + 2] * qz1 + tracks[o0 + 3] * qw1 < 0) {
    qx1 = -qx1; qy1 = -qy1; qz1 = -qz1; qw1 = -qw1;
  }
  let qx = tracks[o0] + (qx1 - tracks[o0]) * a;
  let qy = tracks[o0 + 1] + (qy1 - tracks[o0 + 1]) * a;
  let qz = tracks[o0 + 2] + (qz1 - tracks[o0 + 2]) * a;
  let qw = tracks[o0 + 3] + (qw1 - tracks[o0 + 3]) * a;
  const ql = Math.hypot(qx, qy, qz, qw) || 1;
  outQ[0] = qx / ql; outQ[1] = qy / ql; outQ[2] = qz / ql; outQ[3] = qw / ql;
  outT[0] = tracks[o0 + 4] + (tracks[o1 + 4] - tracks[o0 + 4]) * a;
  outT[1] = tracks[o0 + 5] + (tracks[o1 + 5] - tracks[o0 + 5]) * a;
  outT[2] = tracks[o0 + 6] + (tracks[o1 + 6] - tracks[o0 + 6]) * a;
}

// v' = v * M (row-vector)
export function applyRow(m: ArrayLike<number>, x: number, y: number, z: number, out: Float32Array): void {
  out[0] = x * m[0] + y * m[4] + z * m[8] + m[12];
  out[1] = x * m[1] + y * m[5] + z * m[9] + m[13];
  out[2] = x * m[2] + y * m[6] + z * m[10] + m[14];
}

// Sort frame names the way XMD key records are ordered (lexicographic).
export function sortedBoneNames(names: string[]): string[] {
  return names.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

// Inverse of an affine D3DX row-vector matrix (translation in row 3).
export function invertRow(m: ArrayLike<number>, out?: Mat16): Mat16 {
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[4], a11 = m[5], a12 = m[6];
  const a20 = m[8], a21 = m[9], a22 = m[10];
  const det = a00 * (a11 * a22 - a12 * a21) - a01 * (a10 * a22 - a12 * a20) + a02 * (a10 * a21 - a11 * a20);
  const r = out ?? new Float32Array(16);
  const id = 1 / (det || 1);
  r[0] = (a11 * a22 - a12 * a21) * id; r[1] = (a02 * a21 - a01 * a22) * id; r[2] = (a01 * a12 - a02 * a11) * id; r[3] = 0;
  r[4] = (a12 * a20 - a10 * a22) * id; r[5] = (a00 * a22 - a02 * a20) * id; r[6] = (a02 * a10 - a00 * a12) * id; r[7] = 0;
  r[8] = (a10 * a21 - a11 * a20) * id; r[9] = (a01 * a20 - a00 * a21) * id; r[10] = (a00 * a11 - a01 * a10) * id; r[11] = 0;
  const tx = m[12], ty = m[13], tz = m[14];
  r[12] = -(tx * r[0] + ty * r[4] + tz * r[8]);
  r[13] = -(tx * r[1] + ty * r[5] + tz * r[9]);
  r[14] = -(tx * r[2] + ty * r[6] + tz * r[10]);
  r[15] = 1;
  return r;
}
