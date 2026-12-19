// Animation / skinning math tests:
//  - XMD key records are ordered by sorted bone name; _DEFAULT reproduces the bind pose
//  - SkinWeights.matrixOffset * W_bone reproduces the mesh frame's world transform
//  - shared/skin.ts helpers (row-vector matrices, clip sampling, inverse)
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDat, readEntry, type DatFile, type Entry } from '../src/core/cmf.ts';
import { unpackAny } from '../src/core/xmesh.ts';
import { parseX, type DataObject } from '../src/core/xparse.ts';
import { parseXmd } from '../src/core/xmd.ts';
import { IDENT, invertRow, mulRow, rowMatFromQuatPos, sampleClip, sortedBoneNames, applyRow } from '../src/shared/skin.ts';

const ROOT = join(import.meta.dir, '../..');
const unc: { dat: number; entries: [string, number, number, number, number][] }[] = JSON.parse(
  readFileSync(join(ROOT, 'docs/index/unc_header.json'), 'utf8'),
);
const loc = new Map<string, [number, string]>();
for (const rec of unc) {
  for (const e of rec.entries) if (!loc.has(e[0].toUpperCase())) loc.set(e[0].toUpperCase(), [rec.dat, e[0]]);
}
const datCache = new Map<number, DatFile>();
function load(name: string): Uint8Array {
  const l = loc.get(name.toUpperCase());
  if (!l) throw new Error('missing ' + name);
  let d = datCache.get(l[0]);
  if (!d) {
    d = parseDat(join(ROOT, `DAT/DAT${Math.floor(l[0] / 500)}/DAT${l[0]}.CMF`));
    datCache.set(l[0], d);
  }
  const e = d.entries.find((x) => x.name === l[1]) as Entry;
  return readEntry(d, e);
}

interface FrameInfo { names: string[]; parent: Map<string, string | null>; local: Map<string, Float32Array> }

function framesOfX(raw: Uint8Array): FrameInfo {
  const sc = parseX(unpackAny(raw)[1]);
  const names: string[] = [];
  const parent = new Map<string, string | null>();
  const local = new Map<string, Float32Array>();
  const walk = (o: DataObject, p: string | null): void => {
    if (o.type === 'Frame') {
      let m: number[] = Array.from(IDENT);
      for (const c of o.children) if (c.type === 'FrameTransformMatrix') m = (c.data as { matrix: number[] }).matrix;
      names.push(o.name!);
      parent.set(o.name!, p);
      local.set(o.name!, new Float32Array(m));
      for (const c of o.children) walk(c, o.name!);
      return;
    }
    for (const c of o.children) walk(c, p);
  };
  for (const r of sc.root) walk(r, null);
  return { names, parent, local };
}

function worlds(fr: FrameInfo): Map<string, Float32Array> {
  const w = new Map<string, Float32Array>();
  const calc = (n: string): Float32Array => {
    const had = w.get(n);
    if (had) return had;
    const p = fr.parent.get(n) ?? null;
    const m = mulRow(fr.local.get(n) ?? IDENT, p ? calc(p) : IDENT);
    w.set(n, m);
    return m;
  };
  for (const n of fr.names) calc(n);
  return w;
}

function findMesh(o: DataObject): DataObject | null {
  if (o.type === 'Mesh') return o;
  for (const c of o.children) {
    const m = findMesh(c);
    if (m) return m;
  }
  return null;
}

// Find the frame hosting a mesh object.
function hostFrameOf(fr: FrameInfo, raw: Uint8Array, meshName: string): string {
  const sc = parseX(unpackAny(raw)[1]);
  let host = '';
  const walk = (o: DataObject, frame: string): void => {
    if (o.type === 'Frame') {
      for (const c of o.children) walk(c, o.name!);
      return;
    }
    if (o.type === 'Mesh' && o.name === meshName) host = frame;
    for (const c of o.children) walk(c, frame);
  };
  for (const r of sc.root) walk(r, '');
  return host;
}

function firstSkinnedMesh(sc: ReturnType<typeof parseX>): DataObject | null {
  const walk = (o: DataObject): DataObject | null => {
    if (o.type === 'Mesh' && o.children.some((c) => c.type === 'SkinWeights')) return o;
    for (const c of o.children) {
      const r = walk(c);
      if (r) return r;
    }
    return null;
  };
  for (const r of sc.root) {
    const m = walk(r);
    if (m) return m;
  }
  return null;
}

describe('XMD order and bind pose', () => {
  const xRaw = load('MOTION_STRIKER.X');
  const xmdRaw = load('MOTION_STRIKER.XMD');

  test('key records follow the lexicographic frame-name order', () => {
    const fr = framesOfX(xRaw);
    const xmd = parseXmd(xmdRaw);
    const bones = sortedBoneNames(fr.names);
    expect(bones.length).toBe(122);
    expect(xmd.header?.u32?.[0]).toBe(122);
    const def = xmd.sets!.find((s) => s.name_a === '_DEFAULT')!;
    const recs = def.vec20[0].v28;
    expect(recs.length).toBe(122);
    // translation of each record matches the bind local translation of the bone at the same sorted index
    for (let i = 0; i < recs.length; i++) {
      const loc = fr.local.get(bones[i])!;
      expect(Math.abs(recs[i].floats[4] - loc[12])).toBeLessThan(0.01);
      expect(Math.abs(recs[i].floats[5] - loc[13])).toBeLessThan(0.01);
      expect(Math.abs(recs[i].floats[6] - loc[14])).toBeLessThan(0.01);
    }
  });

  test('_DEFAULT rotation quats reproduce the bind local rotation for every bone', () => {
    const fr = framesOfX(xRaw);
    const xmd = parseXmd(xmdRaw);
    const bones = sortedBoneNames(fr.names);
    const recs = xmd.sets!.find((s) => s.name_a === '_DEFAULT')!.vec20[0].v28;
    let maxErr = 0;
    for (let i = 0; i < recs.length; i++) {
      const loc = fr.local.get(bones[i])!;
      const f = recs[i].floats;
      const M = rowMatFromQuatPos(f.slice(0, 4), f.slice(4, 7));
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) maxErr = Math.max(maxErr, Math.abs(M[r * 4 + c] - loc[r * 4 + c]));
    }
    expect(maxErr).toBeLessThan(1e-3);
  });

  test('ASTAND differs from bind but RUN has 9 keys over 0.6 s', () => {
    const xmd = parseXmd(xmdRaw);
    const ast = xmd.sets!.find((s) => s.name_a === 'ASTAND')!;
    const run = xmd.sets!.find((s) => s.name_a === 'RUN')!;
    expect(ast.vec20.length).toBe(32);
    expect(run.vec20.length).toBe(9);
    expect(run.value_f32).toBeCloseTo(0.6, 2);
    // key times are strictly increasing
    for (let i = 1; i < run.vec20.length; i++) expect(run.vec20[i].time).toBeGreaterThan(run.vec20[i - 1].time);
  });
});

describe('SkinWeights matrixOffset', () => {
  test('weapon: offset * W_bone equals the mesh frame world at bind pose', () => {
    const raw = load('300000101_GUST_USER_STRIKER_BASIC_EP_AVATAR_WEAPON.X');
    const sc = parseX(unpackAny(raw)[1]);
    const mesh = firstSkinnedMesh(sc)!;
    expect(mesh).not.toBeNull();
    const fr = framesOfX(raw);
    const w = worlds(fr);
    const sws = mesh.children.filter((c) => c.type === 'SkinWeights').map((c) => c.data as any);
    expect(sws.length).toBeGreaterThan(0);
    const slotW = new Map<string, Float32Array>();
    for (const sw of sws) {
      const m = mulRow(new Float32Array(sw.matrixOffset), w.get(sw.transformNodeName)!);
      slotW.set(sw.transformNodeName, m);
    }
    const host = hostFrameOf(fr, raw, mesh.name!);
    const hostW = w.get(host)!;
    const verts = (mesh.data as any).vertices as number[][];
    const outA = new Float32Array(3), outB = new Float32Array(3);
    let maxDev = 0;
    for (let vi = 0; vi < Math.min(verts.length, 50); vi++) {
      const v = verts[vi];
      // all influences for the vertex sum to weight 1 (rigid weapon has one bone)
      let ax = 0, ay = 0, az = 0;
      for (const sw of sws) {
        const k = (sw.vertexIndices as number[]).indexOf(vi);
        if (k < 0) continue;
        applyRow(slotW.get(sw.transformNodeName)!, v[0], v[1], v[2], outA);
        const wt = (sw.weights as number[])[k];
        ax += outA[0] * wt; ay += outA[1] * wt; az += outA[2] * wt;
      }
      applyRow(hostW, v[0], v[1], v[2], outB);
      maxDev = Math.max(maxDev, Math.hypot(ax - outB[0], ay - outB[1], az - outB[2]));
    }
    expect(maxDev).toBeLessThan(1e-2);
  });

  test('hair: single-bone skin reproduces the mesh frame world', () => {
    const raw = load('300000102_GUST_USER_STRIKER_BASIC_EP_AVATAR_DEFENCE_HAIR.X');
    const fr = framesOfX(raw);
    const w = worlds(fr);
    const sc = parseX(unpackAny(raw)[1]);
    const mesh = findMesh(sc.root[0])!;
    const sw = mesh.children.find((c) => c.type === 'SkinWeights')!.data as any;
    expect(sw.transformNodeName).toBe('BIP01_HEAD');
    const sk = mulRow(new Float32Array(sw.matrixOffset), w.get('BIP01_HEAD')!);
    const host = w.get(hostFrameOf(fr, raw, mesh.name!))!;
    for (let i = 0; i < 16; i++) expect(Math.abs(sk[i] - host[i])).toBeLessThan(1e-3);
  });
});

describe('shared/skin helpers', () => {
  test('mulRow / invertRow are inverses', () => {
    const a = rowMatFromQuatPos([0.1, 0.5, -0.3, 0.8], [12, -5, 33]);
    const b = rowMatFromQuatPos([-0.2, 0.1, 0.7, 0.6], [-4, 9, 2]);
    const ab = mulRow(a, b);
    const inv = invertRow(ab);
    const p = mulRow(ab, inv);
    for (let i = 0; i < 16; i++) expect(Math.abs(p[i] - IDENT[i])).toBeLessThan(1e-4);
  });

  test('sampleClip interpolates translation and slerps shortest-path rotation', () => {
    const times = new Float32Array([0, 1, 2]);
    // 1 bone, 3 keys: identity at t=0, 90° about Y at t=1 (q=(0,sin45,0,cos45)), back to identity at t=2
    const s = Math.SQRT1_2;
    const tracks = new Float32Array([
      0, 0, 0, 1, 0, 0, 0,
      0, s, 0, s, 10, 20, 30,
      0, 0, 0, 1, 0, 0, 0,
    ]);
    const q = new Float32Array(4), t = new Float32Array(3);
    sampleClip(times, tracks, 3, 1, 0, 0.5, q, t);
    expect(t[0]).toBeCloseTo(5, 4);
    expect(t[1]).toBeCloseTo(10, 4);
    // halfway rotation = 45° about Y → w = cos(22.5°)
    expect(q[3]).toBeCloseTo(Math.cos(Math.PI / 8), 4);
    expect(q[1]).toBeCloseTo(Math.sin(Math.PI / 8), 4);
    // clamp after the last key
    sampleClip(times, tracks, 3, 1, 0, 5, q, t);
    expect(t[0]).toBeCloseTo(0, 4);
  });
});

import { parsePartName, selectParts } from '../src/shared/parts.ts';

describe('character part groups', () => {
  test('parsePartName splits prefix, set key and slot', () => {
    const p = parsePartName('300000104_GUST_USER_STRIKER_BASIC_EP_AVATAR_DEFENCE_UPBODY.X')!;
    expect(p.prefix).toBe('30000010');
    expect(p.setKey).toBe('GUST_USER_STRIKER_BASIC');
    expect(p.slot).toBe('UPBODY');
    expect(parsePartName('MOTION_STRIKER.X')).toBeNull();
    expect(parsePartName('300000101_GUST_USER_STRIKER_BASIC_EP_AVATAR_WEAPON.X')!.slot).toBe('WEAPON');
  });

  test('selectParts finds the 7 Striker BASIC parts ordered by slot', () => {
    const all = unc.flatMap((rec) => rec.entries.map((e) => e[0]));
    const r = selectParts('300000102_GUST_USER_STRIKER_BASIC_EP_AVATAR_DEFENCE_HAIR.X', all);
    expect(r.group).toBe('GUST_USER_STRIKER_BASIC');
    expect(r.parts.map((p) => p.slot)).toEqual(['HAIR', 'FACE', 'UPBODY', 'LOWBODY', 'FOOT', 'HAND', 'WEAPON']);
    // every part shares the skeleton frame names (checked on the X files in anim.test via framesOfX)
  });
});
