// CLOSERS NA 2018-05-08 asset browser server (Bun).
// Serves the game client bundle + JSON/binary asset APIs decoded from the
// original DAT/CMF archives using the TS port of the Python tools.
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname, normalize, resolve } from 'node:path';
import { parseDatBuffer, readEntry, type DatFile, type Entry } from '../core/cmf.ts';
import { unpackAny } from '../core/xmesh.ts';
import { parseX, type DataObject } from '../core/xparse.ts';
import { parseXmd } from '../core/xmd.ts';
import { chunkToData } from '../core/luaData.ts';
import { parseChunk } from '../core/lua51.ts';
import type { XmdFile } from '../core/xmd.ts';
import { selectParts } from '../shared/parts.ts';
import { parsePlanMap, type PlanMap } from '../shared/planmap.ts';
import { parseWorld, type WorldNode } from '../shared/world.ts';

const ROOT = resolve(import.meta.dir, '../../..');
const WEB = resolve(import.meta.dir, '../..');
const PORT = Number(process.env.PORT ?? 5173);

interface UncRec { i: number; crc: number; dat: number; entries: [string, number, number, number, number][] }

// ---------- archive index (lazy, cached) -----------------------------------
let uncIndex: UncRec[] | null = null;
const datCache = new Map<number, DatFile>();

function getUncIndex(): UncRec[] {
  if (!uncIndex) uncIndex = JSON.parse(readFileSync(join(ROOT, 'docs/index/unc_header.json'), 'utf8'));
  return uncIndex!;
}

function datPath(dat: number): string {
  const dir = Math.floor(dat / 500);
  return join(ROOT, `DAT/DAT${dir}/DAT${dat}.CMF`);
}

function loadDat(dat: number): DatFile {
  let d = datCache.get(dat);
  if (!d) {
    d = parseDatBuffer(datPath(dat), new Uint8Array(readFileSync(datPath(dat))));
    datCache.set(dat, d);
    if (datCache.size > 16) {
      // simple LRU-ish eviction
      const first = datCache.keys().next().value as number;
      if (first !== dat) datCache.delete(first);
    }
  }
  return d!;
}

// lazy script pack
let scriptPack: DatFile | null = null;
function loadScriptPack(): DatFile {
  if (!scriptPack) {
    const p = join(ROOT, 'DAT/SCRIPT_PACK.CMF');
    scriptPack = parseDatBuffer(p, new Uint8Array(readFileSync(p)));
  }
  return scriptPack!;
}

// ---------- asset location index -------------------------------------------
interface AssetLoc { dat: number; entry: number; name: string }
let assetMap: Map<string, AssetLoc> | null = null;

function getAssetMap(): Map<string, AssetLoc> {
  if (assetMap) return assetMap;
  const m = new Map<string, AssetLoc>();
  for (const rec of getUncIndex()) {
    for (let i = 0; i < rec.entries.length; i++) {
      const e = rec.entries[i];
      const up = e[0].toUpperCase();
      if (!m.has(up)) m.set(up, { dat: rec.dat, entry: i, name: e[0] });
    }
  }
  assetMap = m;
  return m;
}

// script pack name -> entry index
let spMap: Map<string, Entry> | null = null;
function getSpMap(): Map<string, Entry> {
  if (spMap) return spMap;
  const m = new Map<string, Entry>();
  for (const e of loadScriptPack().entries) m.set(e.name.toUpperCase(), e);
  spMap = m;
  return m;
}

// ---------- decode helpers -------------------------------------------------
function entryByLoc(loc: AssetLoc): { d: DatFile; e: Entry } | null {
  const d = loadDat(loc.dat);
  const e = d.entries[loc.entry];
  if (!e || e.name !== loc.name) {
    // fall back to name lookup
    const f = d.entries.find((x) => x.name === loc.name);
    if (!f) return null;
    return { d, e: f };
  }
  return { d, e };
}

function findAsset(name: string): { d: DatFile; e: Entry; kind: 'dat' | 'script' } | null {
  const up = name.toUpperCase();
  const loc = getAssetMap().get(up);
  if (loc) {
    const r = entryByLoc(loc);
    if (r) return { ...r, kind: 'dat' };
  }
  const sp = getSpMap().get(up);
  if (sp) return { d: loadScriptPack(), e: sp, kind: 'script' };
  return null;
}

interface AssetRow { name: string; up: string; ext: string; raw: number; dat?: number; src: 'dat' | 'script' }
let allAssets: AssetRow[] | null = null;

function allAssetRows(): AssetRow[] {
  if (allAssets) return allAssets;
  const rows: AssetRow[] = [];
  for (const rec of getUncIndex()) {
    for (const e of rec.entries) {
      const n = e[0];
      const dot = n.lastIndexOf('.');
      rows.push({ name: n, up: n.toUpperCase(), ext: dot >= 0 ? n.slice(dot + 1).toUpperCase() : '', raw: e[1], dat: rec.dat, src: 'dat' });
    }
  }
  for (const e of loadScriptPack().entries) {
    const n = e.name;
    const dot = n.lastIndexOf('.');
    rows.push({ name: n, up: n.toUpperCase(), ext: dot >= 0 ? n.slice(dot + 1).toUpperCase() : '', raw: e.rawSize, src: 'script' });
  }
  rows.sort((a, b) => a.up.localeCompare(b.up));
  allAssets = rows;
  return rows;
}

function extCounts(): Record<string, number> {
  const c: Record<string, number> = {};
  for (const r of allAssetRows()) c[r.ext || '(none)'] = (c[r.ext || '(none)'] ?? 0) + 1;
  return c;
}

function listAssets(q: string, ext: string, limit: number, offset: number) {
  const ql = q.toUpperCase();
  const extl = ext.toUpperCase();
  const rows = allAssetRows();
  if (!ql && extl) {
    // filter by ext over sorted rows
    const out: AssetRow[] = [];
    for (const r of rows) if (r.ext === extl) out.push(r);
    return { total: out.length, items: out.slice(offset, offset + limit).map((r) => ({ name: r.name, ext: r.ext, raw: r.raw, dat: r.dat, src: r.src })), truncated: false };
  }
  const out: AssetRow[] = [];
  for (const r of rows) {
    if (extl && r.ext !== extl) continue;
    if (ql && !r.up.includes(ql)) continue;
    out.push(r);
  }
  return {
    total: out.length,
    items: out.slice(offset, offset + limit).map((r) => ({ name: r.name, ext: r.ext, raw: r.raw, dat: r.dat, src: r.src })),
    truncated: false,
  };
}

// ---------- scene -> lightweight mesh JSON for the viewer -------------------
interface ViewerMesh {
  name: string;
  frame: string;
  vertices: number[];
  faces: number[][];
  normals?: number[];
  uvs?: number[];
  materialIndex?: number;
  texture?: string | null;
  skin?: { node: string; indices: number[]; weights: number[]; offset?: number[] }[];
}
interface ViewerScene {
  name: string;
  format: string;
  meshes: ViewerMesh[];
  frames: { name: string; parent: number | null; matrix: number[] }[];
  materials: { color: number[]; power: number | null; texture: string | null }[];
}

function buildViewerScene(name: string, sc: ReturnType<typeof parseX>): ViewerScene {
  const meshes: ViewerMesh[] = [];
  const frames: ViewerScene['frames'] = [];
  const materials: ViewerScene['materials'] = [];
  const frameIdx = new Map<string, number>();

  function visitMesh(mesh: DataObject, frameName: string) {
    const md = mesh.data as { nVertices: number; vertices: number[][]; nFaces: number; faces: number[][] };
    const out: ViewerMesh = {
      name: mesh.name ?? '', frame: frameName,
      vertices: [], faces: md.faces.map((f) => f.slice(0, 3)),
    };
    for (const v of md.vertices) out.vertices.push(v[0], v[1], v[2]);
    const skin: NonNullable<ViewerMesh['skin']> = [];
    const matOut: ViewerScene['materials'] = [];
    for (const c of mesh.children) {
      if (c.type === 'MeshNormals') {
        const nd = c.data as any;
        out.normals = [];
        for (const n of nd.normals) out.normals.push(n[0], n[1], n[2]);
      } else if (c.type === 'MeshTextureCoords') {
        const td = c.data as any;
        out.uvs = [];
        for (const t of td.textureCoords) out.uvs.push(t[0], t[1]);
      } else if (c.type === 'MeshMaterialList') {
        const ml = c.data as any;
        for (const m of c.children) {
          if (m.type === 'Material') {
            const d = m.data as any;
            let tex: string | null = null;
            for (const cc of m.children) if (cc.type === 'TextureFilename') tex = (cc.data as any).filename;
            matOut.push({ color: d.faceColor ?? [1, 1, 1, 1], power: d.power ?? null, texture: tex });
          } else if (m.type === 'TextureFilename') {
            matOut.push({ color: [1, 1, 1, 1], power: null, texture: (m.data as any).filename });
          }
        }
        if (ml && Array.isArray(ml.faceIndexes)) out.materialIndex = ml.faceIndexes;
      } else if (c.type === 'SkinWeights') {
        const sd = c.data as any;
        skin.push({ node: sd.transformNodeName, indices: sd.vertexIndices, weights: sd.weights, offset: sd.matrixOffset });
      }
    }
    // D3DX Material may also appear directly under Mesh
    for (const c of mesh.children) {
      if (c.type === 'Material') {
        const d = c.data as any;
        let tex: string | null = null;
        for (const cc of c.children) if (cc.type === 'TextureFilename') tex = (cc.data as any).filename;
        matOut.push({ color: d.faceColor ?? [1, 1, 1, 1], power: d.power ?? null, texture: tex });
      }
    }
    out.texture = matOut.length && matOut[0].texture ? matOut[0].texture : null;
    if (skin.length) out.skin = skin;
    meshes.push(out);
    materials.push(...matOut);
  }

  function visit(node: DataObject, parentFrame: number | null, frameName: string | null) {
    if (node.type === 'Frame') {
      const idx = frames.length;
      const fname = node.name ?? `frame${idx}`;
      let matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      for (const c of node.children) {
        if (c.type === 'FrameTransformMatrix' && (c.data as any).matrix) matrix = (c.data as any).matrix;
      }
      frames.push({ name: fname, parent: parentFrame, matrix });
      frameIdx.set(fname, idx);
      for (const c of node.children) {
        if (c.type === 'Mesh') visitMesh(c, fname);
        else if (c.type === 'Frame') visit(c, idx, fname);
      }
      return;
    }
    if (node.type === 'Mesh') {
      visitMesh(node, frameName ?? 'root');
      return;
    }
    for (const c of node.children) visit(c, parentFrame, frameName);
  }

  for (const r of sc.root) visit(r, null, null);
  return { name, format: sc.format, meshes, frames, materials };
}

// ---------- animation / motion tables ---------------------------------------
interface XmdTable {
  unitRows: { unit: string; state: string; xmds: string[] }[];
  byFile: { x: string; state: string; xmds: string[] }[];
}
let xmdTable: XmdTable | null = null;

function getXmdTable(): XmdTable {
  if (xmdTable) return xmdTable;
  const sp = loadScriptPack();
  const ent = sp.entries.find((e) => e.name.toUpperCase() === 'XMD_TABLE.LUA');
  const tbl = ent ? (chunkToData(readEntry(sp, ent), 300_000_000) as any) : {};
  const rows = (tbl.m_mapXMDTable ?? []) as any[];
  const byFileRows = (tbl.m_mapXMDTableByMotionFileName ?? []) as any[];
  xmdTable = {
    unitRows: rows.map((r) => ({ unit: String(r[0] ?? ''), state: String(r[1] ?? ''), xmds: (r[2] ?? []).map(String) })),
    byFile: byFileRows.map((r) => ({ x: String(r[0] ?? ''), state: String(r[1] ?? ''), xmds: (r[2] ?? []).map(String) })),
  };
  return xmdTable;
}

function suffixAfterDigits(name: string): string {
  return name.replace(/^\d+_/, '').toUpperCase();
}

function motionsForX(name: string) {
  const up = name.toUpperCase();
  const tbl = getXmdTable();
  const unitPrefix = suffixAfterDigits(up);
  const units = new Set(tbl.unitRows.map((r) => r.unit.toUpperCase()));
  let unit: string | null = null;
  for (const u of units) if (unitPrefix.startsWith(u)) { if (!unit || u.length > unit.length) unit = u; }
  const out: { xmd: string; x: string | null; state: string; group: string }[] = [];
  const seen = new Set<string>();
  if (unit) {
    for (const r of tbl.unitRows) {
      if (r.unit.toUpperCase() !== unit) continue;
      for (const xmd of r.xmds) {
        const key = r.state + '|' + xmd;
        if (seen.has(key)) continue;
        seen.add(key);
        const x = tbl.byFile.find((b) => b.xmds.includes(xmd))?.x ?? null;
        out.push({ xmd, x, state: r.state, group: 'unit' });
      }
    }
  }
  for (const r of tbl.byFile) {
    if (r.x.toUpperCase() !== up) continue;
    for (const xmd of r.xmds) {
      const key = r.state + '|' + xmd;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ xmd, x: r.x, state: r.state, group: 'file' });
    }
  }
  return { unit, motions: out };
}

function skeletonXForXmd(xmdName: string): string | null {
  const tbl = getXmdTable();
  for (const r of tbl.byFile) if (r.xmds.some((m) => m.toUpperCase() === xmdName.toUpperCase())) return r.x;
  const guess = xmdName.replace(/\.XMD$/i, '.X');
  return getAssetMap().has(guess.toUpperCase()) ? guess : null;
}

function frameNamesOfX(scene: ReturnType<typeof parseX>): string[] {
  const names: string[] = [];
  const walk = (o: DataObject) => {
    if (o.type === 'Frame' && o.name) names.push(o.name);
    for (const c of o.children) walk(c);
  };
  for (const r of scene.root) walk(r);
  return names;
}

const f32 = new Float32Array(1);
const f32u8 = new Uint8Array(f32.buffer);

function base64F32(arr: Float32Array): string {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return Buffer.from(bin, 'binary').toString('base64');
}

export function animFor(xmdName: string, setSel: string, refX: string | null, skelOverride: string | null = null) {
  const found = findAsset(xmdName);
  if (!found) return { error: 'xmd not found: ' + xmdName };
  const parsed = parseXmd(readEntry(found.d, found.e));
  if (parsed.format !== 'xmd' || !parsed.sets) return { error: 'not an XMD animation file', format: parsed.format };
  const setsOut = parsed.sets.map((s) => ({ name: s.name_a, duration: s.value_f32, keys: s.vec20.length, bones: s.vec20[0] ? (s.vec20[0].v28.length || s.vec20[0].v40.length) : 0 }));
  if (!setSel) return { xmd: xmdName, sets: setsOut, bones: parsed.header?.u32?.[0] ?? null };

  const set = parsed.sets.find((s) => s.name_a === setSel) ?? parsed.sets.find((s) => s.name_b === setSel);
  if (!set) return { error: 'set not found: ' + setSel, xmd: xmdName, sets: setsOut };
  const nkeys = set.vec20.length;
  // Bone name list: sorted frame names of the companion skeleton .X (the XMD
  // key order is the lexicographic order of the skeleton's frame names).
  let boneNames: string[] = [];
  const skelX = skelOverride ?? skeletonXForXmd(xmdName);
  for (const cand of [skelOverride, skelX, refX]) {
    if (!cand) continue;
    const f = findAsset(cand);
    if (!f) continue;
    try {
      const [kind, body] = unpackAny(readEntry(f.d, f.e));
      void kind;
      const sc = parseX(body);
      const names = frameNamesOfX(sc);
      boneNames = names.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      if (boneNames.length) break;
    } catch { /* ignore */ }
  }
  const nb = set.vec20[0] ? (set.vec20[0].v28.length || set.vec20[0].v40.length) : 0;
  const times = new Float32Array(nkeys);
  // 7 floats per (key,bone): [qx,qy,qz,qw, tx,ty,tz]; scale (v40) applied to pos
  const tracks = new Float32Array(nkeys * nb * 7);
  let o = 0;
  for (let ki = 0; ki < nkeys; ki++) {
    const k = set.vec20[ki];
    times[ki] = k.time;
    const recs = k.v28.length ? k.v28.map((r) => r.floats) : k.v40.map((r) => r.floats);
    for (let bi = 0; bi < nb; bi++) {
      const r = recs[bi];
      if (!r) { tracks[o++] = 0; tracks[o++] = 0; tracks[o++] = 0; tracks[o++] = 1; tracks[o++] = 0; tracks[o++] = 0; tracks[o++] = 0; continue; }
      if (r.length >= 10) {
        tracks[o++] = r[0]; tracks[o++] = r[1]; tracks[o++] = r[2]; tracks[o++] = r[3];
        tracks[o++] = r[7]; tracks[o++] = r[8]; tracks[o++] = r[9];
      } else {
        tracks[o++] = r[0]; tracks[o++] = r[1]; tracks[o++] = r[2]; tracks[o++] = r[3];
        tracks[o++] = r[4]; tracks[o++] = r[5]; tracks[o++] = r[6];
      }
    }
  }
  void f32; void f32u8;
  return {
    xmd: xmdName, set: set.name_a, duration: set.value_f32, nkeys, nbones: nb,
    boneNames: boneNames.length === nb ? boneNames : boneNames.slice(0, nb),
    skeletonX: skelX,
    times: base64F32(times),
    tracks: base64F32(tracks),
  };
}

/** Decode a `*_PLANMAP.LUA` / `*_PLAN_MAP.LUA` asset into a plan map. */
export function planMapFor(name: string): { error: string; name: string } | { name: string; planmap: PlanMap } {
  const found = findAsset(name);
  if (!found) return { error: 'not found: ' + name, name };
  const data = chunkToData(readEntry(found.d, found.e), 300_000_000) as Record<string, unknown>;
  const pm = parsePlanMap(data);
  if (!pm) return { error: 'no m_PlanMapData in ' + name, name };
  return { name, planmap: pm };
}

/** Decode a `WI_*.LUA` world template into placements + plan map references. */
export function worldFor(name: string): { error: string; name: string } | { name: string; world: WorldNode } {
  const found = findAsset(name);
  if (!found) return { error: 'not found: ' + name, name };
  const data = chunkToData(readEntry(found.d, found.e), 300_000_000) as Record<string, unknown>;
  if (!data || !data.WORLD_TEMPLET) return { error: 'no WORLD_TEMPLET in ' + name, name };
  const am = getAssetMap();
  // Build the upper-case name set once per request (asset map is already cached).
  const upper = new Set<string>();
  for (const loc of am.values()) upper.add(loc.name.toUpperCase());
  const world = parseWorld(data, (n) => upper.has(n.toUpperCase()));
  if (!world) return { error: 'no WORLD_TEMPLET in ' + name, name };
  return { name, world };
}

export function partsForX(name: string) {
  const names: string[] = [];
  for (const loc of getAssetMap().values()) if (loc.name.toUpperCase().endsWith('.X')) names.push(loc.name);
  return selectParts(name, names);
}

// ---------- HTTP server -----------------------------------------------------
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.dds': 'application/octet-stream',
};

let clientBundle: Uint8Array | null = null;

async function buildClient(): Promise<Uint8Array> {
  if (clientBundle) return clientBundle;
  const proc = Bun.spawn(['node_modules/.bin/bun', 'build', 'src/client/main.ts', '--target=browser', '--minify', '--outdir', 'build-client'], {
    cwd: WEB, stdout: 'pipe', stderr: 'pipe',
  });
  const code = await proc.exited;
  if (code !== 0) {
    const err = await new Response(proc.stderr).text();
    throw new Error('client build failed: ' + err);
  }
  clientBundle = new Uint8Array(readFileSync(join(WEB, 'build-client/main.js')));
  return clientBundle;
}

const server: ReturnType<typeof Bun.serve> | null = import.meta.main ? Bun.serve({
  port: PORT,
  hostname: '0.0.0.0',
  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    const log = (status: number) => ({ status });
    try {
      if (p === '/api/health') return Response.json({ ok: true, files: getAssetMap().size, scripts: getSpMap().size });

      if (p === '/api/exts') return Response.json(extCounts());

      if (p === '/api/list') {
        const q = url.searchParams.get('q') ?? '';
        const ext = url.searchParams.get('ext') ?? '';
        const limit = Math.min(500, Number(url.searchParams.get('limit') ?? 100));
        const offset = Number(url.searchParams.get('offset') ?? 0);
        return Response.json(listAssets(q, ext, limit, offset));
      }

      if (p === '/api/world') {
        const name = url.searchParams.get('name') ?? '';
        if (!name) return Response.json({ error: 'missing name' }, { status: 400 });
        const res = worldFor(name);
        return Response.json(res, { status: 'error' in res ? 404 : 200 });
      }

      if (p === '/api/planmap') {
        const name = url.searchParams.get('name') ?? '';
        if (!name) return Response.json({ error: 'missing name' }, { status: 400 });
        const res = planMapFor(name);
        return Response.json(res, { status: 'error' in res ? 404 : 200 });
      }

      if (p === '/api/parts') {
        const name = url.searchParams.get('name') ?? '';
        return Response.json(partsForX(name));
      }

      if (p === '/api/motions') {
        const name = url.searchParams.get('name') ?? '';
        return Response.json(motionsForX(name));
      }

      if (p === '/api/anim') {
        const xmd = url.searchParams.get('xmd') ?? '';
        const set = url.searchParams.get('set') ?? '';
        const ref = url.searchParams.get('ref');
        const skel = url.searchParams.get('skel');
        const a = animFor(xmd, set, ref, skel);
        return Response.json(a, { status: a.error && String(a.error).startsWith('set not found') ? 404 : 200 });
      }

      if (p === '/api/export.glb') {
        const name = url.searchParams.get('name') ?? '';
        const xmd = url.searchParams.get('xmd') ?? '';
        const set = url.searchParams.get('set') ?? '';
        const skel = url.searchParams.get('skel') ?? '';
        const merge = url.searchParams.get('merge') === '1';
        const partsParam = url.searchParams.get('parts') ?? '';
        if (!name) return Response.json({ error: 'missing name' }, { status: 400 });
        // Explicit sibling parts (from the viewer's per-slot toggles) win over merge=1.
        const extraParts: string[] = [];
        if (partsParam) {
          const am = getAssetMap();
          for (const pt of partsParam.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 16)) {
            if (pt.toUpperCase() === name.toUpperCase()) continue;
            const hit = [...am.values()].find((loc) => loc.name.toUpperCase() === pt.toUpperCase());
            if (hit) extraParts.push(hit.name);
          }
        } else if (merge) {
          const pn = partsForX(name);
          for (const pt of pn.parts.slice(0, 10)) if (pt.name.toUpperCase() !== name.toUpperCase()) extraParts.push(pt.name);
        }
        const tmpDir = join(WEB, 'build-client');
        if (!existsSync(tmpDir)) mkdirSync(tmpDir, { recursive: true });
        const out = join(tmpDir, `export-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.glb`);
        const args = ['python3', join(ROOT, 'tools/xglb.py'), out, name];
        if (xmd) args.push(xmd);
        if (set) args.push(set);
        if (skel) args.push('--skeleton', skel);
        if (extraParts.length) args.push('--merge', extraParts.join(','));
        const proc = Bun.spawn(args, { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' });
        const code = await proc.exited;
        if (code !== 0) {
          const err = await new Response(proc.stderr).text();
          return Response.json({ error: 'glb export failed', detail: err.slice(0, 2000) }, { status: 500 });
        }
        const bytes = readFileSync(out);
        try { await Bun.file(out).delete(); } catch { /* ignore */ }
        const fname = name.replace(/[^A-Za-z0-9_.-]/g, '_').replace(/\.X$/i, '') + (xmd ? '-' + set.replace(/[^A-Za-z0-9_]/g, '_') : '') + '.glb';
        return new Response(new Blob([bytes as unknown as BlobPart]), {
          headers: {
            'content-type': 'model/gltf-binary',
            'content-disposition': `attachment; filename="${fname}"`,
            'content-length': String(bytes.length),
          },
        });
      }

      if (p === '/api/asset') {
        const name = url.searchParams.get('name') ?? '';
        const found = findAsset(name);
        if (!found) return Response.json({ error: 'not found', name }, { status: 404 });
        const raw = readEntry(found.d, found.e);
        const up = name.toUpperCase();
        if (up.endsWith('.XET') || up.endsWith('.TET') || up.endsWith('.FX') || up.endsWith('.LUA')) {
          if (up.endsWith('.LUA')) {
            const data = chunkToData(raw, 300_000_000);
            return Response.json({ name, kind: 'lua', data });
          }
          return Response.json({ name, kind: 'binary', size: raw.length, hex: Buffer.from(raw.subarray(0, 64)).toString('hex') });
        }
        if (up.endsWith('.XMD')) {
          const sc = parseXmd(raw);
          return Response.json({ name, kind: 'xmd', scene: sc });
        }
        if (up.endsWith('.X')) {
          const [kind, body] = unpackAny(raw);
          const sc = parseX(body);
          const scene = buildViewerScene(name, sc);
          return Response.json({ name, kind: 'x', container: kind, scene });
        }
        if (up.endsWith('.DDS') || up.endsWith('.PNG') || up.endsWith('.TGA') || up.endsWith('.BMP') || up.endsWith('.PSD') || up.endsWith('.OGG')) {
          const mime = up.endsWith('.OGG') ? 'audio/ogg' : up.endsWith('.PNG') ? 'image/png' :
            up.endsWith('.TGA') ? 'image/x-tga' : up.endsWith('.BMP') ? 'image/bmp' : up.endsWith('.PSD') ? 'image/vnd.adobe.photoshop' : 'application/octet-stream';
          return new Response(new Blob([raw as BlobPart]), { headers: { 'content-type': mime, 'content-length': String(raw.length) } });
        }
        return Response.json({ name, kind: 'binary', size: raw.length });
      }

      if (p === '/' || p === '/index.html') {
        return new Response(readFileSync(join(WEB, 'public/index.html')), { headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      if (p === '/app.js') {
        return new Response(new Blob([(await buildClient()) as BlobPart]), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
      }
      if (p === '/app.css') {
        return new Response(readFileSync(join(WEB, 'public/app.css')), { headers: { 'content-type': 'text/css; charset=utf-8' } });
      }
      // static fallback from public/
      const rel = normalize(p).replace(/^([/\\])+/, '');
      const fp = join(WEB, 'public', rel);
      if (fp.startsWith(join(WEB, 'public')) && existsSync(fp) && statSync(fp).isFile()) {
        return new Response(readFileSync(fp), { headers: { 'content-type': MIME[extname(fp)] ?? 'application/octet-stream' } });
      }
      return new Response('not found: ' + p, { status: 404 });
    } catch (e) {
      return Response.json({ error: String(e instanceof Error ? e.stack : e) }, { status: 500 });
    }
  },
}) : null;

export { server };
if (import.meta.main) console.log(`CLOSERS viewer server on http://0.0.0.0:${PORT}`);
