import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parseDat, readEntry } from '../src/core/cmf.ts';
import { unpackAny } from '../src/core/xmesh.ts';
import { parseX } from '../src/core/xparse.ts';
import { parseXmd } from '../src/core/xmd.ts';
import { chunkToData } from '../src/core/luaData.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const fx = JSON.parse(readFileSync(ROOT + 'web/test/parity.json', 'utf8'));

const datCache = new Map<string, ReturnType<typeof parseDat>>();
function dat(path: string) {
  if (!datCache.has(path)) datCache.set(path, parseDat(path));
  return datCache.get(path)!;
}

test('parity: 40 random .X files', () => {
  let mismatches = 0;
  for (const f of fx.x) {
    if (f.err) continue;
    const d = dat(ROOT + `DAT/DAT${Math.floor(f.dat / 500)}/DAT${f.dat}.CMF`);
    const e = d.entries.find((x) => x.name === f.name)!;
    const [kind, raw] = unpackAny(readEntry(d, e));
    const sc = parseX(raw);
    let nm = 0, nv = 0, nf = 0;
    const tex = new Set<string>();
    const walk = (o: any) => {
      if (o.type === 'Mesh') { nm++; nv += o.data.nVertices; nf += o.data.nFaces; }
      if (o.type === 'TextureFilename' && o.data.filename) tex.add(o.data.filename);
      o.children.forEach(walk);
    };
    sc.root.forEach(walk);
    const got: any = { kind, fmt: sc.format, meshes: nm, verts: nv, faces: nf };
    const exp: any = { kind: f.kind, fmt: f.fmt, meshes: f.meshes, verts: f.verts, faces: f.faces };
    if (JSON.stringify(got) !== JSON.stringify(exp)) {
      mismatches++;
      console.log('MISMATCH', f.name, got, exp);
    }
  }
  expect(mismatches).toBe(0);
});

test('parity: 30 random .XMD files', () => {
  let mismatches = 0;
  for (const f of fx.xmd) {
    if (f.err) continue;
    const d = dat(ROOT + `DAT/DAT${Math.floor(f.dat / 500)}/DAT${f.dat}.CMF`);
    const e = d.entries.find((x) => x.name === f.name)!;
    const raw = readEntry(d, e);
    const sc = parseXmd(raw);
    if (sc.format !== 'xmd') continue;
    const got = { hdr: sc.header!.format, nset: sc.sets!.length, set0: sc.sets![0].name_a, keys: sc.sets!.map((s) => s.vec20.length), consumed: sc.consumed, size: sc.size };
    const exp = { hdr: f.hdr, nset: f.nset, set0: f.set0, keys: f.keys, consumed: f.consumed, size: f.size };
    if (JSON.stringify(got) !== JSON.stringify(exp)) {
      mismatches++;
      console.log('MISMATCH', f.name, JSON.stringify(got), JSON.stringify(exp));
    }
  }
  expect(mismatches).toBe(0);
});

test('parity: 20 random LUA data chunks (canonical JSON sha)', () => {
  const d = dat(ROOT + 'DAT/SCRIPT_PACK.CMF');
  let mismatches = 0;
  for (const f of fx.lua) {
    if (f.err) continue;
    const e = d.entries.find((x) => x.name === f.name)!;
    const data = chunkToData(readEntry(d, e), 300_000_000);
    // canonical JSON identical to python json.dumps(sort_keys=True, separators=(',',':'))
    const canon = (v: any): string => {
      if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
      if (v && typeof v === 'object') {
        const ks = Object.keys(v).sort();
        return '{' + ks.map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
      }
      return JSON.stringify(v);
    };
    const s = canon(data);
    const sha = createHash('sha256').update(s).digest('hex').slice(0, 16);
    if (sha !== f.sha) {
      mismatches++;
      console.log('MISMATCH', f.name, 'got', sha, 'len', s.length, 'want', f.sha, 'len', f.len);
    }
  }
  expect(mismatches).toBe(0);
});
