// CLOSERS asset explorer client (three.js).
// Left: asset list from /api/list. Right: scene viewer + detail panel.
// Supported assets: .X meshes (three.js BufferGeometry), .XMD animation summary,
// .LUA data tables (JSON tree), textures, audio.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { decodeDds } from './dds.ts';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('canvas');
const viewerEl = $<HTMLElement>('viewer');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0d1015);
const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 10_000_000);
camera.position.set(300, 200, 400);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;

const hemi = new THREE.HemisphereLight(0xffffff, 0x334455, 2.0);
scene.add(hemi);
const dir = new THREE.DirectionalLight(0xffffff, 2.2);
dir.position.set(1, 2, 1.5);
scene.add(dir);
const dir2 = new THREE.DirectionalLight(0x99bbff, 1.0);
dir2.position.set(-1, -1, -1);
scene.add(dir2);

const grid = new THREE.GridHelper(2000, 40, 0x334455, 0x223040);
grid.position.y = -0.01;
scene.add(grid);

const clock = new THREE.Clock();
function resize() {
  const w = viewerEl.clientWidth, h = viewerEl.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(viewerEl);
resize();

const _clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(0.1, _clock.getDelta());
  if ($<HTMLInputElement>('autoRotate').checked) {
    contentRoot.rotation.y += 0.006;
  }
  if (anim && anim.clip && anim.playing) {
    anim.time += dt;
    if (anim.time > anim.clip.duration) anim.time = anim.time % Math.max(0.001, anim.clip.duration);
    applyAnimation(anim.time);
    const tt = $('animTime');
    if (tt) tt.textContent = `${anim.time.toFixed(2)} / ${anim.clip.duration.toFixed(2)}s`;
  }
  controls.update();
  renderer.render(scene, camera);
}

// ---------- scene content --------------------------------------------------
const contentRoot = new THREE.Group();
scene.add(contentRoot);

function clearContent() {
  anim = null;
  frameObjByName.clear();
  $('animctrl').hidden = true;
  for (const c of [...contentRoot.children]) {
    contentRoot.remove(c);
    c.traverse((o: any) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (m.map) m.map.dispose();
          m.dispose();
        }
      }
    });
  }
}

function frameMatrixToThree(m: number[]): THREE.Matrix4 {
  // DirectX row-major 4x4 (translation in m[12..14] in D3DX row-vector convention)
  // three.js Matrix4.set() takes row-major arguments and transposes internally,
  // so passing the D3DX array directly gives the transposed (column-vector) form.
  const t = new THREE.Matrix4();
  t.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], m[12], m[13], m[14], m[15]);
  return t;
}

interface VSkin { node: string; indices: number[]; weights: number[]; offset?: number[] }
interface VScene {
  name: string;
  format: string;
  meshes: {
    name: string; frame: string; vertices: number[]; faces: number[][];
    normals?: number[]; uvs?: number[]; materialIndex?: number[]; texture?: string | null;
    skin?: VSkin[];
  }[];
  frames: { name: string; parent: number | null; matrix: number[] }[];
  materials: { color: number[]; power: number | null; texture: string | null }[];
}

// ---------- global animation state (CPU skinning, D3DX row-vector math) -----
import { IDENT, mulRow, rowMatFromQuatPos, sampleClip, type Mat16 } from '../shared/skin.ts';

interface SkinnedPart {
  geo: THREE.BufferGeometry;
  orig: Float32Array;

  // unique bones referenced by this mesh (slot -> bone frame name, offset row matrix)
  slotName: string[];
  slotOffset: Float32Array[];
  // flattened per-influence arrays: vertex index, bone slot, weight
  vIdx: Int32Array;
  bSlot: Int32Array;
  w: Float32Array;
  hasWeight: Uint8Array;
  // scratch
  boneMat: Float32Array[]; // slot -> offset * W_bone (world-space skin matrix)
}

interface AnimClip {
  times: Float32Array;
  tracks: Float32Array; // nkeys * nbones * 7 (qx,qy,qz,qw, tx,ty,tz)
  nkeys: number;
  nbones: number;
  duration: number;
  boneNames: string[];
}

interface AnimState {
  clip: AnimClip | null;
  time: number;
  playing: boolean;
  // frame hierarchy of the displayed .X
  frameNames: string[]; // index -> name (frames order)
  frameParent: number[]; // index -> parent index (-1 root)
  frameIndex: Map<string, number>;
  bindLocal: Mat16[]; // by frame index
  world: Mat16[]; // scratch by frame index
  skinned: SkinnedPart[];
  // skeleton frame objects (for non-skinned mesh attachment); built in showX
  order: number[]; // frame indices sorted parents-first
  lastDirty: boolean;
}
let anim: AnimState | null = null;

const _sq = new Float32Array(4);
const _st = new Float32Array(3);
const _tmpM: Mat16 = new Float32Array(16);

function applyAnimation(time: number): void {
  const st = anim;
  if (!st) return;
  const nf = st.frameNames.length;
  // 1) local matrices: bind or sampled from clip
  const locals: Mat16[] = new Array(nf);
  for (let i = 0; i < nf; i++) locals[i] = st.bindLocal[i];
  const clip = st.clip;
  if (clip) {
    for (let t = 0; t < clip.nbones; t++) {
      const fi = st.frameIndex.get(clip.boneNames[t]);
      if (fi === undefined) continue;
      sampleClip(clip.times, clip.tracks, clip.nkeys, clip.nbones, t, time, _sq, _st);
      st.bindLocal[fi]; // keep reference (not mutated)
      locals[fi] = rowMatFromQuatPos(_sq, _st);
    }
  }
  // 2) world matrices: W = L * W_parent (row-vector), parents first
  for (const fi of st.order) {
    const p = st.frameParent[fi];
    const pw = p >= 0 ? st.world[p] : IDENT;
    mulRow(locals[fi], pw, st.world[fi]);
  }
  // 3) non-skinned mesh frame objects (only needed when clip drives the frames)
  if (frameObjByName.size) {
    for (const [name, obj] of frameObjByName) {
      const fi = st.frameIndex.get(name);
      if (fi === undefined) continue;
      // convert row-vector world to three column-vector matrix
      const w = st.world[fi];
      obj.matrix.set(
        w[0], w[4], w[8], w[12],
        w[1], w[5], w[9], w[13],
        w[2], w[6], w[10], w[14],
        w[3], w[7], w[11], w[15],
      );
      obj.matrixAutoUpdate = false;
      obj.matrixWorldNeedsUpdate = true;
    }
  }
  // 4) CPU skinning: v_world = sum_i w_i * (v_local * offset_i * W_bone_i)
  for (const part of st.skinned) {
    for (let s = 0; s < part.slotName.length; s++) {
      const fi = st.frameIndex.get(part.slotName[s]);
      const W = fi !== undefined ? st.world[fi] : IDENT;
      mulRow(part.slotOffset[s], W, part.boneMat[s]);
    }
    const pos = part.geo.getAttribute('position') as THREE.BufferAttribute;
    const out = pos.array as Float32Array;
    out.fill(0);
    const orig = part.orig;
    const n = part.vIdx.length;
    for (let k = 0; k < n; k++) {
      const vi = part.vIdx[k];
      const M = part.boneMat[part.bSlot[k]];
      const wt = part.w[k];
      const x = orig[vi * 3], y = orig[vi * 3 + 1], z = orig[vi * 3 + 2];
      out[vi * 3] += wt * (x * M[0] + y * M[4] + z * M[8] + M[12]);
      out[vi * 3 + 1] += wt * (x * M[1] + y * M[5] + z * M[9] + M[13]);
      out[vi * 3 + 2] += wt * (x * M[2] + y * M[6] + z * M[10] + M[14]);
    }
    for (let vi = 0; vi < part.hasWeight.length; vi++) {
      if (!part.hasWeight[vi]) { out[vi * 3] = orig[vi * 3]; out[vi * 3 + 1] = orig[vi * 3 + 1]; out[vi * 3 + 2] = orig[vi * 3 + 2]; }
    }
    pos.needsUpdate = true;
  }
  st.lastDirty = false;
}
const frameObjByName = new Map<string, THREE.Object3D>();
void _tmpM;

async function loadTexture(name: string | null): Promise<THREE.Texture | null> {
  if (!name) return null;
  try {
    const r = await fetch('/api/asset?name=' + encodeURIComponent(name));
    if (!r.ok) return null;
    const buf = new Uint8Array(await r.arrayBuffer());
    if (buf.length > 4 && buf[0] === 0x89 && buf[1] === 0x50) {
      const bmp = await createImageBitmap(new Blob([buf as BlobPart], { type: 'image/png' }));
      const tex = new THREE.Texture(bmp);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      return tex;
    }
    if (buf.length > 4 && buf[0] === 0x44 && buf[1] === 0x44 && buf[2] === 0x53 && buf[3] === 0x20) {
      const dds = decodeDds(buf);
      if (!dds) return null;
      const tex = new THREE.DataTexture(dds.data, dds.width, dds.height, THREE.RGBAFormat);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      return tex;
    }
    return null;
  } catch {
    return null;
  }
}

function makeMaterial(m: VScene['materials'][number] | undefined): THREE.MeshStandardMaterial {
  const c = m?.color ?? [1, 1, 1, 1];
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(c[0], c[1], c[2]),
    roughness: 0.75,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });
  return mat;
}

let currentTexCache = new Map<string, THREE.Texture>();

function toCol(w: ArrayLike<number>): THREE.Matrix4 {
  // row-vector D3DX matrix -> three column-vector Matrix4 (transpose)
  const m = new THREE.Matrix4();
  m.set(
    w[0], w[4], w[8], w[12],
    w[1], w[5], w[9], w[13],
    w[2], w[6], w[10], w[14],
    w[3], w[7], w[11], w[15],
  );
  return m;
}

async function showX(sceneData: VScene, name: string, container: string) {
  clearContent();
  frameObjByName.clear();
  currentTexCache = new Map();
  const nf = sceneData.frames.length;
  const frameNames = sceneData.frames.map((f) => f.name);
  const frameParent = sceneData.frames.map((f) => (f.parent !== null && f.parent >= 0 ? f.parent : -1));
  const frameIndex = new Map<string, number>();
  frameNames.forEach((n, i) => frameIndex.set(n, i));
  const bindLocal: Mat16[] = sceneData.frames.map((f) => new Float32Array(f.matrix));
  const world: Mat16[] = [];
  for (let i = 0; i < nf; i++) world.push(new Float32Array(16));
  // parents-first order
  const depth = (i: number): number => { let d = 0, p = frameParent[i]; while (p >= 0) { d++; p = frameParent[p]; } return d; };
  const order = frameNames.map((_, i) => i).sort((a, b) => depth(a) - depth(b));
  for (const fi of order) {
    const p = frameParent[fi];
    mulRow(bindLocal[fi], p >= 0 ? world[p] : IDENT, world[fi]);
  }

  const st: AnimState = {
    clip: null, time: 0, playing: false,
    frameNames, frameParent, frameIndex, bindLocal, world, skinned: [], order,
    lastDirty: false,
  };
  anim = st;

  // Create three objects per frame for non-skinned attachments
  const frameObjs: THREE.Object3D[] = [];
  for (let i = 0; i < nf; i++) {
    const o = new THREE.Object3D();
    o.name = frameNames[i];
    o.matrixAutoUpdate = false;
    o.matrix.copy(toCol(world[i]));
    frameObjs.push(o);
    frameObjByName.set(frameNames[i], o);
  }
  // NOTE: all frame objects are attached flat to contentRoot; their matrices
  // are set to full world transforms (D3DX row-vector world converted to
  // three's column-vector form). Nesting them would double-apply the world.
  for (let i = 0; i < nf; i++) contentRoot.add(frameObjs[i]);

  let totalV = 0, totalF = 0;
  let box = new THREE.Box3();
  for (const m of sceneData.meshes) {
    const geo = new THREE.BufferGeometry();
    const orig = new Float32Array(m.vertices);
    const pos = new THREE.BufferAttribute(orig.slice(), 3);
    geo.setAttribute('position', pos);
    if (m.normals && m.normals.length === m.vertices.length) {
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(m.normals), 3));
    }
    if (m.uvs && m.uvs.length === (m.vertices.length / 3) * 2) {
      geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(m.uvs), 2));
    }
    const idx: number[] = [];
    for (const f of m.faces) {
      for (let k = 1; k + 1 < f.length; k++) idx.push(f[0], f[k], f[k + 1]);
    }
    geo.setIndex(idx);
    if (!m.normals || m.normals.length !== m.vertices.length) geo.computeVertexNormals();
    geo.computeBoundingBox();
    if (geo.boundingBox) box.union(geo.boundingBox);

    const mat = makeMaterial(undefined);
    if (m.texture && !currentTexCache.has(m.texture)) {
      const t = await loadTexture(m.texture);
      if (t) currentTexCache.set(m.texture, t);
    }
    if (m.texture && currentTexCache.has(m.texture)) {
      mat.map = currentTexCache.get(m.texture)!;
      mat.color.setRGB(1, 1, 1);
      mat.needsUpdate = true;
    }
    const meshObj = new THREE.Mesh(geo, mat);
    meshObj.name = m.name;
    if (m.skin && m.skin.length) {
      // CPU-skinned: vertices are in model space at bind pose -> attach to root
      const slotName: string[] = [];
      const slotOffset: Float32Array[] = [];
      const slotMap = new Map<string, number>();
      const vIdx: number[] = [], bSlot: number[] = [], wts: number[] = [];
      for (const sw of m.skin) {
        let slot = slotMap.get(sw.node);
        if (slot === undefined) {
          slot = slotName.length;
          slotMap.set(sw.node, slot);
          slotName.push(sw.node);
          slotOffset.push(sw.offset ? new Float32Array(sw.offset) : IDENT.slice());
        }
        for (let k = 0; k < sw.indices.length; k++) {
          vIdx.push(sw.indices[k]); bSlot.push(slot); wts.push(sw.weights[k]);
        }
      }
      const hasWeight = new Uint8Array(m.vertices.length / 3);
      for (const i of vIdx) if (i >= 0 && i < hasWeight.length) hasWeight[i] = 1;
      st.skinned.push({
        geo, orig,
        slotName, slotOffset,
        vIdx: Int32Array.from(vIdx), bSlot: Int32Array.from(bSlot), w: Float32Array.from(wts),
        hasWeight,
        boneMat: slotName.map(() => new Float32Array(16)),
      });
      // CPU skinning writes world-space coords (offset * W_bone * v), so the mesh
      // hangs directly under contentRoot (identity transform).
      contentRoot.add(meshObj);
    } else {
      const host = frameObjByName.get(m.frame) ?? null;
      (host ?? contentRoot).add(meshObj);
    }
    totalV += m.vertices.length / 3;
    totalF += m.faces.length;
  }

  // apply bind pose through the skinning path (weapon/rigid parts need
  // offset * W_bone to move from mesh-local to model space)
  applyAnimation(0);
  box = new THREE.Box3();
  contentRoot.traverse((o: any) => {
    if (o.isMesh && o.geometry) {
      const pa = o.geometry.getAttribute('position');
      if (pa) {
        o.geometry.computeBoundingBox();
        if (o.geometry.boundingBox) {
          const bb = o.geometry.boundingBox.clone();
          o.updateMatrixWorld(true);
          bb.applyMatrix4(o.matrixWorld);
          box.union(bb);
        }
      }
    }
  });
  // motion list for this .X
  await loadMotionsFor(name);

  fitCamera(box);
  $('info').textContent = `${sceneData.meshes.length} meshes · ${totalV} verts · ${totalF} faces · ${sceneData.frames.length} frames · ${container}`;
  $('overlay').querySelector('#title')!.textContent = name;
  $('overlay').querySelector('#meta')!.textContent = `format=${sceneData.format} · container=${container}`;

  const d = $('d-body');
  d.textContent = JSON.stringify({
    name, format: sceneData.format, container,
    meshes: sceneData.meshes.map((m) => ({
      name: m.name, frame: m.frame, verts: m.vertices.length / 3, faces: m.faces.length,
      texture: m.texture, hasNormals: !!m.normals, hasUVs: !!m.uvs, skinned: !!m.skin?.length,
    })),
    frames: sceneData.frames.length,
    materials: sceneData.materials,
  }, null, 1).slice(0, 20000);
}

// ---------- motion loading ------------------------------------------------
let motionSets: { xmd: string; set: string; duration: number }[] = [];

async function loadMotionsFor(xName: string) {
  motionSets = [];
  const ctrl = $('animctrl');
  ctrl.hidden = true;
  const sel = $<HTMLSelectElement>('animSet');
  sel.innerHTML = '';
  try {
    const r = await fetch('/api/motions?name=' + encodeURIComponent(xName));
    const res = await r.json();
    const motions: { xmd: string; state: string }[] = res.motions ?? [];
    const seen = new Set<string>();
    for (const mo of motions.slice(0, 12)) {
      const rr = await fetch('/api/anim?xmd=' + encodeURIComponent(mo.xmd));
      const info = await rr.json();
      for (const s of info.sets ?? []) {
        const key = mo.xmd + '|' + s.name;
        if (seen.has(key)) continue;
        seen.add(key);
        motionSets.push({ xmd: mo.xmd, set: s.name, duration: s.duration });
      }
    }
    if (motionSets.length) {
      const opt0 = document.createElement('option');
      opt0.value = '-1';
      opt0.textContent = '（無動畫／綁定姿態）';
      sel.appendChild(opt0);
      motionSets.forEach((ms, i) => {
        const o = document.createElement('option');
        o.value = String(i);
        o.textContent = `${ms.set} · ${ms.xmd.replace(/\.XMD$/i, '')} (${ms.duration.toFixed(2)}s)`;
        sel.appendChild(o);
      });
      sel.value = '0';
      ctrl.hidden = false;
      // auto pick the first non-default set if available
      const pick = motionSets.findIndex((m) => m.set !== '_DEFAULT');
      sel.value = String(pick >= 0 ? pick : 0);
      await selectMotion(Number(sel.value), xName);
    }
  } catch (e) {
    console.warn('motions', e);
  }
}

async function selectMotion(i: number, refX: string) {
  if (!anim) return;
  if (i < 0) {
    anim.clip = null;
    anim.playing = false;
    $<HTMLButtonElement>('animPlay').textContent = '▶';
    applyAnimation(0);
    $('animTime').textContent = '';
    return;
  }
  const ms = motionSets[i];
  if (!ms) return;
  try {
    const r = await fetch(`/api/anim?xmd=${encodeURIComponent(ms.xmd)}&set=${encodeURIComponent(ms.set)}&ref=${encodeURIComponent(refX)}`);
    const a = await r.json();
    if (a.error) { console.warn(a.error); return; }
    const times = frameB64ToF32(a.times);
    const tracks = frameB64ToF32(a.tracks);
    anim.clip = { times, tracks, nkeys: a.nkeys, nbones: a.nbones, duration: a.duration, boneNames: a.boneNames };
    anim.time = 0;
    anim.playing = true;
    $<HTMLButtonElement>('animPlay').textContent = '❚❚';
    applyAnimation(0);
  } catch (e) {
    console.warn('anim', e);
  }
}

function frameB64ToF32(b64: string): Float32Array {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Float32Array(u8.buffer);
}

function fitCamera(box: THREE.Box3) {
  if (box.isEmpty()) {
    camera.position.set(300, 200, 400);
    controls.target.set(0, 0, 0);
    controls.update();
    return;
  }
  const c = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const r = Math.max(size.x, size.y, size.z, 1);
  controls.target.copy(c);
  camera.position.set(c.x + r * 0.9, c.y + r * 0.6, c.z + r * 0.9);
  camera.near = r / 1000;
  camera.far = r * 100;
  camera.updateProjectionMatrix();
  controls.update();
  const g = grid as any;
  if (g) {
    const scale = Math.max(1, r / 200);
    grid.scale.set(scale, 1, scale);
    grid.position.set(c.x, box.min.y, c.z);
  }
}

async function showXmd(res: any, name: string) {
  clearContent();
  const sc = res.scene;
  if (!sc || sc.format !== 'xmd') {
    $('d-body').textContent = JSON.stringify(res, null, 1).slice(0, 20000);
    return;
  }
  // Draw bones as points/lines if we can find the matching .X skeleton? Show key stats.
  const sets = sc.sets as any[];
  const lines: string[] = [];
  lines.push(`header=${sc.header.format} sets=${sets.length} consumed=${sc.consumed}/${sc.size}`);
  for (const s of sets.slice(0, 40)) {
    lines.push(`  set ${JSON.stringify(s.name_a)} val=${s.value_f32.toFixed(3)} keys=${s.vec20.length} v40=${s.vec20[0]?.v40.length ?? 0} v28=${s.vec20[0]?.v28.length ?? 0}`);
  }
  $('d-body').textContent = lines.join('\n');
  $('overlay').querySelector('#title')!.textContent = name;
  $('overlay').querySelector('#meta')!.textContent = `XMD · ${sets.length} animation sets`;
  $('info').textContent = `${sets.length} sets`;
}

async function showLua(res: any, name: string) {
  clearContent();
  $('overlay').querySelector('#title')!.textContent = name;
  $('overlay').querySelector('#meta')!.textContent = 'LUA data table';
  const keys = Object.keys(res.data);
  const summary: string[] = [];
  for (const k of keys.slice(0, 50)) {
    const v = res.data[k];
    let desc: string;
    if (Array.isArray(v)) desc = `array[${v.length}]`;
    else if (v && typeof v === 'object') desc = `object{${Object.keys(v).length} keys}`;
    else desc = JSON.stringify(v).slice(0, 80);
    summary.push(`${k}: ${desc}`);
  }
  $('d-body').textContent = summary.join('\n');
  $('info').textContent = `${keys.length} top-level globals`;
}

// ---------- asset list ----------------------------------------------------
let listState = { q: '', ext: '', offset: 0, total: 0, items: [] as any[], selected: '' };

async function refreshExts() {
  const r = await fetch('/api/exts');
  const c = await r.json() as Record<string, number>;
  const sel = $<HTMLSelectElement>('ext');
  for (const [ext, n] of Object.entries(c).sort((a, b) => b[1] - a[1])) {
    if (ext === '(none)') continue;
    const o = document.createElement('option');
    o.value = ext;
    o.textContent = `${ext} (${n})`;
    sel.appendChild(o);
  }
  $('stats').textContent = `${Object.values(c).reduce((a, b) => a + b, 0)} entries`;
}

let reqSeq = 0;
async function refreshList(reset = true) {
  if (reset) { listState.offset = 0; listState.items = []; }
  const seq = ++reqSeq;
  const r = await fetch(`/api/list?q=${encodeURIComponent(listState.q)}&ext=${encodeURIComponent(listState.ext)}&limit=200&offset=${listState.offset}`);
  const data = await r.json();
  if (seq !== reqSeq) return;
  listState.total = data.total;
  listState.items.push(...data.items);
  listState.offset += data.items.length;
  renderList();
}

function renderList() {
  const ul = $('list');
  ul.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const it of listState.items) {
    const li = document.createElement('li');
    if (it.name === listState.selected) li.className = 'sel';
    const ext = document.createElement('span');
    ext.className = 'ext';
    ext.textContent = it.ext;
    li.appendChild(ext);
    li.appendChild(document.createTextNode(it.name));
    li.title = `${it.name} (${it.raw} B${it.dat !== undefined ? ', DAT' + it.dat : ', SCRIPT_PACK'})`;
    li.onclick = () => selectAsset(it.name);
    frag.appendChild(li);
  }
  ul.appendChild(frag);
  $('count').textContent = `顯示 ${listState.items.length} / ${listState.total} 筆` + (listState.q ? `（搜尋 "${listState.q}"）` : '');
  $<HTMLButtonElement>('more').hidden = listState.items.length >= listState.total;
}

async function selectAsset(name: string) {
  listState.selected = name;
  renderList();
  $('overlay').querySelector('#title')!.textContent = name;
  $('overlay').querySelector('#meta')!.textContent = '載入中…';
  $('d-body').textContent = 'loading…';
  try {
    const r = await fetch('/api/asset?name=' + encodeURIComponent(name));
    const res = await r.json();
    if (res.error) { $('d-body').textContent = JSON.stringify(res, null, 1); return; }
    if (res.kind === 'x') {
      await showX(res.scene as VScene, name, res.container);
      $('d-extra').innerHTML = '';
      const mats = res.scene.materials as VScene['materials'];
      if (mats.length) {
        const div = document.createElement('div');
        div.className = 'mats';
        for (const m of mats) {
          const el = document.createElement('div');
          el.className = 'mat';
          const c = m.color ?? [1, 1, 1, 1];
          const sw = document.createElement('span');
          sw.className = 'swatch';
          sw.style.background = `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;
          el.appendChild(sw);
          el.appendChild(document.createTextNode(`${m.texture ?? '(no texture)'}${m.power !== null ? '  power=' + m.power.toFixed(1) : ''}`));
          div.appendChild(el);
        }
        $('d-extra').appendChild(div);
      }
    } else if (res.kind === 'xmd') {
      await showXmd(res, name);
    } else if (res.kind === 'lua') {
      await showLua(res, name);
    } else {
      $('d-body').textContent = JSON.stringify(res, null, 1).slice(0, 20000);
    }
  } catch (e) {
    $('d-body').textContent = 'error: ' + String(e);
  }
}

// ---------- wire up ---------------------------------------------------------
let debounce: any = null;
$<HTMLInputElement>('q').addEventListener('input', (e) => {
  listState.q = (e.target as HTMLInputElement).value.trim();
  clearTimeout(debounce);
  debounce = setTimeout(() => refreshList(true), 180);
});
$<HTMLSelectElement>('ext').addEventListener('change', (e) => {
  listState.ext = (e.target as HTMLSelectElement).value;
  refreshList(true);
});
$<HTMLButtonElement>('more').addEventListener('click', () => refreshList(false));
$<HTMLInputElement>('wire').addEventListener('change', (e) => {
  const on = (e.target as HTMLInputElement).checked;
  contentRoot.traverse((o: any) => {
    if (o.isMesh) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) m.wireframe = on;
    }
  });
});
$<HTMLInputElement>('grid').addEventListener('change', (e) => {
  grid.visible = (e.target as HTMLInputElement).checked;
});
$<HTMLSelectElement>('animSet').addEventListener('change', (e) => {
  const v = Number((e.target as HTMLSelectElement).value);
  selectMotion(v, listState.selected);
});
$<HTMLButtonElement>('animPlay').addEventListener('click', () => {
  if (!anim || !anim.clip) return;
  anim.playing = !anim.playing;
  $<HTMLButtonElement>('animPlay').textContent = anim.playing ? '❚❚' : '▶';
});

(async () => {
  await refreshExts();
  listState.q = '';
  await refreshList(true);
  animate();
})();
