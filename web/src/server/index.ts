// CLOSERS NA 2018-05-08 asset browser server (Bun).
// Serves the game client bundle + JSON/binary asset APIs decoded from the
// original DAT/CMF archives using the TS port of the Python tools.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize, resolve } from 'node:path';
import { parseDatBuffer, readEntry, type DatFile, type Entry } from '../core/cmf.ts';
import { unpackAny } from '../core/xmesh.ts';
import { parseX, type DataObject } from '../core/xparse.ts';
import { parseXmd } from '../core/xmd.ts';
import { chunkToData } from '../core/luaData.ts';
import { parseChunk } from '../core/lua51.ts';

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
  skin?: { node: string; indices: number[]; weights: number[] }[];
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
        skin.push({ node: sd.transformNodeName, indices: sd.vertexIndices, weights: sd.weights });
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

const server = Bun.serve({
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
});

console.log(`CLOSERS viewer server on http://0.0.0.0:${PORT}`);
