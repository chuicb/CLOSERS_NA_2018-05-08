import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseDat, readEntry } from '../src/core/cmf.ts';
import { unpackAny } from '../src/core/xmesh.ts';
import { parseX } from '../src/core/xparse.ts';

const ROOT = new URL('../../', import.meta.url).pathname;

function loadX(dat: number, name: string) {
  const d = parseDat(ROOT + `DAT/DAT${Math.floor(dat / 500)}/DAT${dat}.CMF`);
  const e = d.entries.find((x) => x.name === name)!;
  return readEntry(d, e);
}

test('bzip-binary .X parses (2ND_RARE_AVATAR_UP_LINE)', () => {
  const blob = loadX(2, '2ND_RARE_AVATAR_UP_LINE.X');
  const [kind, raw] = unpackAny(blob);
  expect(kind).toBe('bzip-binary');
  const sc = parseX(raw);
  expect(sc.format).toBe('bin');
  expect(sc.root.length).toBe(1);
  const root = sc.root[0];
  expect(root.type).toBe('Frame');
  expect(root.name).toBe('SCENE_ROOT');
  const mesh = root.children[1].children[1];
  expect(mesh.type).toBe('Mesh');
  const data = mesh.data as { nVertices: number; nFaces: number; vertices: number[][]; faces: number[][] };
  expect(data.nVertices).toBe(174);
  expect(data.nFaces).toBe(148);
  expect(data.vertices.length).toBe(174);
  expect(data.faces.length).toBe(148);
  expect(data.vertices[0][0]).toBeCloseTo(-416.0338, 3);
});

test('fallback xdeflate path works (300001106_..._FOOT.X)', () => {
  const d = parseDat(ROOT + 'DAT/DAT0/DAT55.CMF');
  const e = d.entries.find((x) => x.name === '300001106_GUST_USER_STRIKER_CLOTH_04_A_EP_AVATAR_DEFENCE_FOOT.X')!;
  const blob = readEntry(d, e);
  const [kind, raw] = unpackAny(blob);
  expect(kind).toBe('bzip-binary');
  const sc = parseX(raw);
  let meshes = 0;
  const walk = (o: any) => { if (o.type === 'Mesh') meshes++; o.children.forEach(walk); };
  sc.root.forEach(walk);
  expect(meshes).toBeGreaterThan(0);
});

test('plain text .X parses (300423805 LANCER)', () => {
  const d = parseDat(ROOT + 'DAT/DAT3/DAT1826.CMF');
  const e = d.entries.find((x) => x.name.startsWith('300423805_GUST_USER_LANCER_CLOTH_57_A'))!;
  const blob = readEntry(d, e);
  const [kind, raw] = unpackAny(blob);
  expect(kind).toBe('plain');
  const sc = parseX(raw);
  expect(sc.format).toBe('txt');
});
