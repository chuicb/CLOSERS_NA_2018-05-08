// CLOSERS asset explorer client (three.js).
// Left: asset list from /api/list. Right: scene viewer + detail panel.
// Supported assets: .X meshes (three.js BufferGeometry), .XMD animation summary,
// .LUA data tables (JSON tree), textures, audio.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { decodeDds } from './dds.ts';
import { parsePlanMap } from '../shared/planmap.ts';
import { parseWorld } from '../shared/world.ts';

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

// Per-slot visibility for a merged character (slot -> part names + meshes)
interface SlotToggle { slot: string; names: string[]; meshes: THREE.Object3D[] }
let slotToggles: SlotToggle[] = [];

function clearContent() {
  anim = null;
  frameObjByName.clear();
  slotToggles = [];
  $('animctrl').hidden = true;
  const slotsEl = document.getElementById('slots');
  if (slotsEl) slotsEl.innerHTML = '';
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

interface AnimSkeleton {
  frameNames: string[]; // index -> name
  frameParent: number[]; // index -> parent index (-1 root)
  frameIndex: Map<string, number>;
  bindLocal: Mat16[]; // bind local matrix per frame
  world: Mat16[]; // scratch world per frame
  order: number[]; // parents-first order
}

interface AnimState {
  skel: AnimSkeleton;
  skinned: SkinnedPart[];
  clip: AnimClip | null;
  time: number;
  playing: boolean;
}
let anim: AnimState | null = null;

const _sq = new Float32Array(4);
const _st = new Float32Array(3);

function applyAnimation(time: number): void {
  const st = anim;
  if (!st) return;
  const sk = st.skel;
  const nf = sk.frameNames.length;
  // 1) local matrices: bind by default, sampled where the clip has a track
  const locals: Mat16[] = new Array(nf);
  for (let i = 0; i < nf; i++) locals[i] = sk.bindLocal[i];
  const clip = st.clip;
  if (clip) {
    for (let t = 0; t < clip.nbones; t++) {
      const fi = sk.frameIndex.get(clip.boneNames[t]);
      if (fi === undefined) continue;
      sampleClip(clip.times, clip.tracks, clip.nkeys, clip.nbones, t, time, _sq, _st);
      locals[fi] = rowMatFromQuatPos(_sq, _st);
    }
  }
  // 2) world matrices: W = L * W_parent (D3DX row-vector), parents first
  for (const fi of sk.order) {
    const p = sk.frameParent[fi];
    mulRow(locals[fi], p >= 0 ? sk.world[p] : IDENT, sk.world[fi]);
  }
  // 3) drive the three frame objects with world matrices.
  // Keys are "<prefix>:<frameName>" (prefix "" for single-part views).
  for (const [key, obj] of frameObjByName) {
    const cut = key.indexOf(':');
    const fi = sk.frameIndex.get(cut >= 0 ? key.slice(cut + 1) : key);
    if (fi === undefined) continue;
    const w = sk.world[fi];
    obj.matrix.set(
      w[0], w[4], w[8], w[12],
      w[1], w[5], w[9], w[13],
      w[2], w[6], w[10], w[14],
      w[3], w[7], w[11], w[15],
    );
    obj.matrixAutoUpdate = false;
    obj.matrixWorldNeedsUpdate = true;
  }
  // 4) CPU skinning: v_world = sum_i w_i * (v * matrixOffset_i * W_bone_i)
  for (const part of st.skinned) {
    for (let s = 0; s < part.slotName.length; s++) {
      const fi = sk.frameIndex.get(part.slotName[s]);
      const W = fi !== undefined ? sk.world[fi] : IDENT;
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
}
const frameObjByName = new Map<string, THREE.Object3D>();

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

interface AddSceneResult { meshes: number; verts: number; faces: number; frames: number; skinned: number }

function buildSkeleton(sceneData: VScene): AnimSkeleton {
  const nf = sceneData.frames.length;
  const frameNames = sceneData.frames.map((f) => f.name);
  const frameParent = sceneData.frames.map((f) => (f.parent !== null && f.parent >= 0 ? f.parent : -1));
  const frameIndex = new Map<string, number>();
  frameNames.forEach((n, i) => frameIndex.set(n, i));
  const bindLocal: Mat16[] = sceneData.frames.map((f) => new Float32Array(f.matrix));
  const world: Mat16[] = [];
  for (let i = 0; i < nf; i++) world.push(new Float32Array(16));
  const depth = (i: number): number => { let d = 0, p = frameParent[i]; while (p >= 0) { d++; p = frameParent[p]; } return d; };
  const order = frameNames.map((_, i) => i).sort((a, b) => depth(a) - depth(b));
  for (const fi of order) {
    const p = frameParent[fi];
    mulRow(bindLocal[fi], p >= 0 ? world[p] : IDENT, world[fi]);
  }
  return { frameNames, frameParent, frameIndex, bindLocal, world, order };
}

// Adds one .X scene into the current scene content and records its skinned
// parts into `skinned`. Frame objects are named `<prefix>:<frame>`.
async function addXScene(sceneData: VScene, prefix: string, skinned: SkinnedPart[], parent: THREE.Object3D = contentRoot): Promise<AddSceneResult> {
  const nf = sceneData.frames.length;
  const world: Mat16[] = [];
  for (let i = 0; i < nf; i++) world.push(new Float32Array(16));
  // bind worlds for the initial frame object transforms
  for (const fi of (() => {
    const depth = (i: number): number => { let d = 0, p = sceneData.frames[i].parent; while (p !== null && p >= 0) { d++; p = sceneData.frames[p].parent; } return d; };
    return sceneData.frames.map((_, i) => i).sort((a, b) => depth(a) - depth(b));
  })()) {
    const p = sceneData.frames[fi].parent;
    mulRow(new Float32Array(sceneData.frames[fi].matrix), p !== null && p >= 0 ? world[p] : IDENT, world[fi]);
  }
  const frameObjs: THREE.Object3D[] = [];
  for (let i = 0; i < nf; i++) {
    const o = new THREE.Object3D();
    const key = prefix + ':' + sceneData.frames[i].name;
    o.name = key;
    o.matrixAutoUpdate = false;
    o.matrix.copy(toCol(world[i]));
    frameObjs.push(o);
    frameObjByName.set(key, o);
    parent.add(o);
  }
  let verts = 0, faces = 0, skinnedCount = 0;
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
    meshObj.name = prefix ? prefix + '/' + m.name : m.name;
    if (m.skin && m.skin.length) {
      skinnedCount++;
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
      skinned.push({
        geo, orig, slotName, slotOffset,
        vIdx: Int32Array.from(vIdx), bSlot: Int32Array.from(bSlot), w: Float32Array.from(wts),
        hasWeight,
        boneMat: slotName.map(() => new Float32Array(16)),
      });
      // CPU skinning writes world-space coords (offset * W_bone * v)
      parent.add(meshObj);
    } else {
      const host = frameObjByName.get(prefix + ':' + m.frame) ?? null;
      (host ?? parent).add(meshObj);
    }
    verts += m.vertices.length / 3;
    faces += m.faces.length;
  }
  return { meshes: sceneData.meshes.length, verts, faces, frames: nf, skinned: skinnedCount };
}

function skinnedBBox(): THREE.Box3 {
  const box = new THREE.Box3();
  contentRoot.traverse((o: any) => {
    if (o.isMesh && o.geometry) {
      if (!o.geometry.getAttribute('position')) return;
      o.geometry.computeBoundingBox();
      if (o.geometry.boundingBox) {
        const bb = o.geometry.boundingBox.clone();
        o.updateMatrixWorld(true);
        bb.applyMatrix4(o.matrixWorld);
        box.union(bb);
      }
    }
  });
  return box;
}

async function showX(sceneData: VScene, name: string, container: string, motionSource: string) {
  clearContent();
  currentTexCache = new Map();
  const skel = buildSkeleton(sceneData);
  const skinned: SkinnedPart[] = [];
  const st: AnimState = { skel, skinned, clip: null, time: 0, playing: false };
  anim = st;
  const r = await addXScene(sceneData, '', skinned);
  applyAnimation(0);
  await loadMotionsFor(motionSource);
  fitCamera(skinnedBBox());
  $('info').textContent = `${r.meshes} meshes · ${r.verts} verts · ${r.faces} faces · ${r.frames} frames · ${container}` + (r.skinned ? ` · ${r.skinned} skinned` : '');
  $('overlay').querySelector('#title')!.textContent = name;
  $('overlay').querySelector('#meta')!.textContent = `format=${sceneData.format} · container=${container}`;
  $('d-body').textContent = JSON.stringify({
    name, format: sceneData.format, container,
    meshes: sceneData.meshes.map((m) => ({
      name: m.name, frame: m.frame, verts: m.vertices.length / 3, faces: m.faces.length,
      texture: m.texture, hasNormals: !!m.normals, hasUVs: !!m.uvs, skinned: !!m.skin?.length,
    })),
    frames: sceneData.frames.length,
    materials: sceneData.materials,
  }, null, 1).slice(0, 20000);
  $('d-extra').innerHTML = renderMatList(sceneData.materials);
}

function renderMatList(mats: VScene['materials']): string {
  if (!mats.length) return '';
  let h = '<div class="mats">';
  for (const m of mats) {
    const c = m.color ?? [1, 1, 1, 1];
    const rgb = `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;
    h += `<div class="mat"><span class="swatch" style="background:${rgb}"></span>${escapeHtml(m.texture ?? '(no texture)')}${m.power !== null ? '  power=' + m.power.toFixed(1) : ''}</div>`;
  }
  return h + '</div>';
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
}

// Assemble sibling parts of the same character set (e.g. 300000102 + ...104/105/106)
// around the shared MOTION_*.X skeleton and drive them with one clip.
async function showGroup(parts: { name: string; slot: string }[], primary: string, primaryScene: VScene, primaryContainer: string) {
  clearContent();
  currentTexCache = new Map();
  // Load all part scenes
  const ordered = parts.slice().sort((a, b) => (a.name === primary ? -1 : b.name === primary ? 1 : 0));
  const loaded: { name: string; slot: string; scene: VScene; container: string }[] = [];
  for (const p of ordered) {
    if (p.name === primary) {
      loaded.push({ name: primary, slot: p.slot, scene: primaryScene, container: primaryContainer });
      continue;
    }
    try {
      const rr = await fetch('/api/asset?name=' + encodeURIComponent(p.name));
      const res = await rr.json();
      if (res.kind === 'x') loaded.push({ name: p.name, slot: p.slot, scene: res.scene as VScene, container: res.container });
    } catch (e) { console.warn('part', p.name, e); }
  }
  // Skeleton: first MOTION_*.X from the primary's motion list, else the primary's own frames
  const mot = await fetch('/api/motions?name=' + encodeURIComponent(primary)).then((x) => x.json()).catch(() => ({ motions: [] }));
  let skelX: string | null = null;
  for (const m of (mot.motions ?? []) as { x: string | null }[]) { if (m.x) { skelX = m.x; break; } }
  let skelScene: VScene | null = null;
  if (skelX) {
    try {
      const rr = await fetch('/api/asset?name=' + encodeURIComponent(skelX));
      const res = await rr.json();
      if (res.kind === 'x') skelScene = res.scene as VScene;
    } catch { /* fall through */ }
  }
  const skeletonSource = skelScene ? skelX! : primary;
  const sceneForSkel = skelScene ?? primaryScene;
  const skel = buildSkeleton(sceneForSkel);
  const skinned: SkinnedPart[] = [];
  anim = { skel, skinned, clip: null, time: 0, playing: false };
  let totalM = 0, totalV = 0, totalF = 0, totalSk = 0;
  for (const p of loaded) {
    const r = await addXScene(p.scene, p.name, skinned);
    totalM += r.meshes; totalV += r.verts; totalF += r.faces; totalSk += r.skinned;
    // Collect this part's meshes (skinned ones hang off contentRoot, others off a frame)
    const meshes: THREE.Object3D[] = [];
    const prefix = p.name + '/';
    contentRoot.traverse((o: any) => { if (o.isMesh && typeof o.name === 'string' && o.name.startsWith(prefix)) meshes.push(o); });
    let tg = slotToggles.find((t) => t.slot === p.slot);
    if (!tg) { tg = { slot: p.slot, names: [], meshes: [] }; slotToggles.push(tg); }
    tg.names.push(p.name);
    tg.meshes.push(...meshes);
  }
  buildSlotToggles();
  applyAnimation(0);
  await loadMotionsFor(primary, skeletonSource);
  fitCamera(skinnedBBox());
  $('info').textContent = `${loaded.length} parts · ${totalM} meshes · ${totalV} verts · ${totalF} faces · skeleton ${skeletonSource}` + (totalSk ? ` · ${totalSk} skinned` : '');
  $('overlay').querySelector('#title')!.textContent = primary + '  [' + loaded.length + ' parts]';
  $('overlay').querySelector('#meta')!.textContent = loaded.map((p) => p.slot).join(' + ');
  $('d-body').textContent = JSON.stringify({
    parts: loaded.map((p) => ({ name: p.name, slot: p.slot, meshes: p.scene.meshes.length, frames: p.scene.frames.length })),
    skeleton: skeletonSource,
    skeletonFrames: skel.frameNames.length,
  }, null, 1);
  let h = '';
  for (const p of loaded) h += `<div class="mats"><b>${escapeHtml(p.slot)}</b>${renderMatList(p.scene.materials)}</div>`;
  $('d-extra').innerHTML = h;
}

function buildSlotToggles(): void {
  const host = document.getElementById('slots');
  if (!host) return;
  host.innerHTML = '';
  if (slotToggles.length < 2) return;
  for (const tg of slotToggles) {
    const lab = document.createElement('label');
    lab.title = tg.names.join('\n');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.dataset.slot = tg.slot;
    cb.addEventListener('change', () => {
      tg.meshes.forEach((m) => { m.visible = cb.checked; });
      lab.classList.toggle('off', !cb.checked);
    });
    lab.appendChild(cb);
    lab.appendChild(document.createTextNode(tg.slot));
    host.appendChild(lab);
  }
}

// Names of the parts whose slot checkbox is currently ticked (for GLB export).
function visibleSlotParts(): string[] | null {
  if (slotToggles.length < 2) return null;
  const out: string[] = [];
  for (const tg of slotToggles) {
    const cb = document.querySelector<HTMLInputElement>(`#slots input[data-slot="${tg.slot}"]`);
    if (cb && !cb.checked) continue;
    out.push(...tg.names);
  }
  return out;
}

// ---------- motion loading ------------------------------------------------
interface MotionSet { xmd: string; set: string; duration: number }
let motionSets: MotionSet[] = [];
let motionSkeletonOverride: string | null = null;

// Load the list of (xmd, set) pairs for a part. Set lists come from
// /api/anim?xmd=... (cheap); tracks are only fetched when a set is selected.
async function loadMotionsFor(xName: string, skelX: string | null = null) {
  motionSets = [];
  motionSkeletonOverride = skelX;
  const ctrl = $('animctrl');
  ctrl.hidden = true;
  const sel = $<HTMLSelectElement>('animSet');
  sel.innerHTML = '';
  try {
    const r = await fetch('/api/motions?name=' + encodeURIComponent(xName));
    const res = await r.json();
    const motions: { xmd: string; state: string }[] = res.motions ?? [];
    const seen = new Set<string>();
    for (const mo of motions) {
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
      const groups = new Map<string, HTMLOptGroupElement>();
      for (const xmd of new Set(motionSets.map((m) => m.xmd))) {
        const g = document.createElement('optgroup');
        g.label = xmd.replace(/\.XMD$/i, '');
        groups.set(xmd, g);
        sel.appendChild(g);
      }
      const opt0 = document.createElement('option');
      opt0.value = '-1';
      opt0.textContent = '（綁定姿態．不播放）';
      sel.appendChild(opt0);
      motionSets.forEach((ms, i) => {
        const o = document.createElement('option');
        o.value = String(i);
        o.textContent = `${ms.set} (${ms.duration.toFixed(2)}s)`;
        groups.get(ms.xmd)!.appendChild(o);
      });
      ctrl.hidden = false;
      // auto pick the first non-_DEFAULT set
      const pick = motionSets.findIndex((m) => m.set !== '_DEFAULT' && m.set.toUpperCase() !== 'ASTAND');
      const idx = pick >= 0 ? pick : 0;
      sel.value = String(idx);
      await selectMotion(idx, xName);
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
    let url = `/api/anim?xmd=${encodeURIComponent(ms.xmd)}&set=${encodeURIComponent(ms.set)}&ref=${encodeURIComponent(refX)}`;
    if (motionSkeletonOverride) url += `&skel=${encodeURIComponent(motionSkeletonOverride)}`;
    const r = await fetch(url);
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

// ---------- plan map (m_PlanMapData) ---------------------------------------
// Collision planes are drawn as translucent triangles (flat shading), check
// points as spheres joined by their Next edges, and routes as polylines.
function buildPlanMapGroup(pm: NonNullable<ReturnType<typeof parsePlanMap>>): { group: THREE.Group; radius: number } {
  const st = pm.stats;
  const group = new THREE.Group();
  group.name = 'planmap';
  // planes: one merged BufferGeometry, double-sided, world coordinates
  const pos: number[] = [];
  const col: number[] = [];
  const stageColor = new Map<string, THREE.Color>();
  let ci = 0;
  for (const pl of pm.planes) {
    if (!stageColor.has(pl.stageId)) {
      const c = new THREE.Color().setHSL(((ci += 0.137) % 1), 0.55, 0.55);
      stageColor.set(pl.stageId, c);
    }
    const c = stageColor.get(pl.stageId)!;
    for (const [a, b, cc] of pl.triangles) {
      for (const idx of [a, b, cc]) {
        const v = pl.vertices[idx];
        pos.push(v[0], v[1], v[2]);
        col.push(c.r, c.g, c.b);
      }
    }
  }
  if (pos.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
    geo.computeVertexNormals();
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.55, side: THREE.DoubleSide,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    });
    group.add(new THREE.Mesh(geo, mat));
    group.add(new THREE.LineSegments(
      new THREE.EdgesGeometry(geo, 1),
      new THREE.LineBasicMaterial({ color: 0x8899aa, transparent: true, opacity: 0.35 }),
    ));
  }
  // checkpoints: spheres at m_Pos (or the first Next pos) + directed edges
  const ptMat = new THREE.MeshBasicMaterial({ color: 0xffcc33 });
  const sphere = new THREE.SphereGeometry(1, 10, 8);
  const cpPos: number[][] = [];
  for (const cp of pm.checkpoints) {
    const p = cp.pos ?? cp.nextPos[0] ?? null;
    if (p) cpPos.push(p);
  }
  const idPos = new Map<number, number[]>();
  for (const cp of pm.checkpoints) { const p = cp.pos ?? cp.nextPos[0]; if (p && cp.id !== null) idPos.set(cp.id, p); }
  const lines: number[] = [];
  for (const cp of pm.checkpoints) {
    const from = cp.pos ?? cp.nextPos[0];
    if (!from) continue;
    for (const np of cp.nextPos) lines.push(from[0], from[1], from[2], np[0], np[1], np[2]);
    if (!cp.nextPos.length) {
      for (const nid of cp.nextIds) {
        const np = idPos.get(nid);
        if (np) lines.push(from[0], from[1], from[2], np[0], np[1], np[2]);
      }
    }
  }
  if (lines.length) {
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(lines), 3));
    group.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0xffaa22 })));
  }
  // scale markers relative to map size
  const extent = st.min && st.max ? Math.max(st.max[0] - st.min[0], st.max[2] - st.min[2], 1) : 1000;
  const r = Math.max(extent * 0.004, 1);
  for (const p of cpPos) {
    const m = new THREE.Mesh(sphere, ptMat);
    m.position.set(p[0], p[1], p[2]);
    m.scale.setScalar(r);
    group.add(m);
  }
  // routes: polylines
  for (const rt of pm.routes) {
    if (rt.points.length < 2) continue;
    const pts: number[] = [];
    for (let i = 0; i + 1 < rt.points.length; i++) {
      const a = rt.points[i], b = rt.points[i + 1];
      pts.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
    group.add(new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0x55ddff })));
  }
  return { group, radius: r };
}

async function showPlanMap(data: any, name: string) {
  clearContent();
  const pm = parsePlanMap(data);
  $('overlay').querySelector('#title')!.textContent = name;
  if (!pm) {
    $('d-body').textContent = 'no m_PlanMapData';
    $('info').textContent = '';
    return;
  }
  const st = pm.stats;
  const { group } = buildPlanMapGroup(pm);
  contentRoot.add(group);
  const box = new THREE.Box3();
  if (st.min && st.max) box.set(new THREE.Vector3(...st.min), new THREE.Vector3(...st.max));
  fitCamera(box);
  $('overlay').querySelector('#meta')!.textContent =
    `PlanMap · ${st.planes} planes · ${st.checkpoints} checkpoints · ${st.routes} routes`;
  $('info').textContent =
    `${st.planes} planes · ${st.vertices} verts · ${st.triangles} tris · ${st.checkpoints} checkpoints · ${st.stages.length} stages`;
  $('d-body').textContent = JSON.stringify({
    stages: st.stages,
    planes: pm.planes.map((p) => ({
      name: p.name, stage: p.stageId, verts: p.vertices.length, tris: p.triangles.length,
      variables: Object.keys(p.variables).length ? p.variables : undefined,
      bounds: p.boundingRect,
    })),
    checkpoints: pm.checkpoints.map((c) => ({ id: c.id, pos: c.pos, next: c.nextIds, before: c.beforeIds })),
    routes: pm.routes.map((r) => ({ name: r.name, points: r.points.length })),
  }, null, 1).slice(0, 40000);
  $('d-extra').innerHTML = st.stages
    .map((s: string) => `<div class="mats"><b>${escapeHtml(s)}</b> ${pm.planes.filter((p) => p.stageId === s).length} planes</div>`)
    .join('');
}

// ---------- world template (WORLD_TEMPLET) ---------------------------------
// D3DX left-handed placement matrix: world = T * Rz * Ry * Rx * S (degrees).
function worldMatrix(p: { move: number[]; rotateDeg: number[]; scale: number[] }): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  const s = new THREE.Matrix4().makeScale(p.scale[0], p.scale[1], p.scale[2]);
  const rx = new THREE.Matrix4().makeRotationX(THREE.MathUtils.degToRad(p.rotateDeg[0]));
  const ry = new THREE.Matrix4().makeRotationY(THREE.MathUtils.degToRad(p.rotateDeg[1]));
  const rz = new THREE.Matrix4().makeRotationZ(THREE.MathUtils.degToRad(p.rotateDeg[2]));
  const t = new THREE.Matrix4().makeTranslation(p.move[0], p.move[1], p.move[2]);
  m.multiply(t).multiply(rz).multiply(ry).multiply(rx).multiply(s);
  return m;
}

async function showWorld(data: any, name: string) {
  clearContent();
  const w = parseWorld(data);
  $('overlay').querySelector('#title')!.textContent = name;
  if (!w) { $('d-body').textContent = 'no WORLD_TEMPLET'; return; }
  const group = new THREE.Group();
  group.name = 'world';
  let loaded = 0, failed = 0, verts = 0;
  const BATCH = 8;
  for (let i = 0; i < w.placements.length; i += BATCH) {
    const batch = w.placements.slice(i, i + BATCH);
    const results = await Promise.all(batch.map(async (p) => {
      try {
        const r = await fetch('/api/asset?name=' + encodeURIComponent(p.meshName));
        if (!r.ok) return { p, scene: null };
        const j = await r.json();
        return { p, scene: j.kind === 'x' ? (j.scene as VScene) : null };
      } catch { return { p, scene: null }; }
    }));
    for (const { p, scene } of results) {
      if (!scene) { failed++; continue; }
      loaded++;
      const sub = new THREE.Group();
      sub.name = 'object:' + p.meshName;
      sub.matrixAutoUpdate = false;
      sub.matrix.copy(worldMatrix(p));
      group.add(sub);
      await addXScene(scene, '', [], sub);
      for (const m of scene.meshes) verts += m.vertices.length / 3;
    }
  }
  contentRoot.add(group);
  // Optional plan-map overlay (collision planes + checkpoints) under the same world
  let pmInfo = '';
  if (w.planMapLuaResolved) {
    try {
      const r = await fetch('/api/planmap?name=' + encodeURIComponent(w.planMapLuaResolved));
      if (r.ok) {
        const j = await r.json();
        if (j.planmap) {
          const { group: pmGroup } = buildPlanMapGroup(j.planmap);
          pmGroup.name = 'planmap-overlay';
          contentRoot.add(pmGroup);
          pmInfo = ` · planmap ${j.planmap.stats.planes}p/${j.planmap.stats.checkpoints}cp`;
        }
      }
    } catch { /* ignore */ }
  }
  const box = new THREE.Box3().setFromObject(contentRoot);
  fitCamera(box.isEmpty() ? defaultWorldBox(w) : box);
  $('overlay').querySelector('#meta')!.textContent =
    `WORLD_TEMPLET · ${loaded} meshes` + (failed ? ` (+${failed} missing)` : '') + ` · sky ${w.stats.sky}${pmInfo}`;
  $('info').textContent =
    `${w.stats.objects} objects · ${w.stats.sky} sky · ${loaded} loaded · ${verts} verts${w.bgm ? ' · ' + w.bgm : ''}`;
  $('d-body').textContent = JSON.stringify({
    id: w.id, name: w.name, bgm: w.bgm, planMap: w.planMapLua, planMapResolved: w.planMapLuaResolved,
    planMapMeshes: w.planMapMeshes, startingPos: w.startingPos, fog: w.fog, light: w.light,
    stats: w.stats,
    placements: w.placements.slice(0, 200).map((p) => ({
      mesh: p.meshName, move: p.move, rot: p.rotateDeg, scale: p.scale, layer: p.layer,
      priority: p.priority, lightColor: p.lightColor, billboard: p.billboard, xet: p.xeXet, sky: p.isSky,
    })),
  }, null, 1).slice(0, 40000);
  $('d-extra').innerHTML = `<div class="mats"><b>${w.stats.objects} objects</b>` +
    w.stats.layers.map((l) => `<div class="mat">layer ${escapeHtml(l)}</div>`).join('') + '</div>';
}

function defaultWorldBox(w: ReturnType<typeof parseWorld> & object): THREE.Box3 {
  const box = new THREE.Box3();
  for (const p of w.placements) box.expandByPoint(new THREE.Vector3(p.move[0], p.move[1], p.move[2]));
  return box;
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
      const scene = res.scene as VScene;
      let usedGroup = false;
      if ($<HTMLInputElement>('groupToggle').checked) {
        try {
          const pr = await fetch('/api/parts?name=' + encodeURIComponent(name));
          const pd = await pr.json();
          // Cap at 10 parts (a full outfit + weapon + alpha variant is <= 10) to
          // avoid pulling dozens of scenes for odd accessory sets.
          const sel = (pd.parts ?? []).slice(0, 10);
          if (sel.length > 1) {
            await showGroup(sel, name, scene, res.container);
            usedGroup = true;
          }
        } catch (e) { console.warn('parts', e); }
      }
      if (!usedGroup) await showX(scene, name, res.container, name);
    } else if (res.kind === 'xmd') {
      await showXmd(res, name);
    } else if (res.kind === 'lua') {
      if (res.data && res.data.m_PlanMapData) await showPlanMap(res.data, name);
      else if (res.data && res.data.WORLD_TEMPLET) await showWorld(res.data, name);
      else await showLua(res, name);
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
$<HTMLInputElement>('groupToggle').addEventListener('change', () => {
  if (listState.selected) selectAsset(listState.selected);
});
$<HTMLInputElement>('grid').addEventListener('change', (e) => {
  grid.visible = (e.target as HTMLInputElement).checked;
});
$<HTMLButtonElement>('exportGlb').addEventListener('click', async () => {
  const nm = listState.selected;
  if (!nm) return;
  // merge=1 is set from the 角色拼合 toggle below
  const idx = Number($<HTMLSelectElement>('animSet').value);
  const ms = idx >= 0 ? motionSets[idx] : null;
  let q = '/api/export.glb?name=' + encodeURIComponent(nm);
  if (ms) q += '&xmd=' + encodeURIComponent(ms.xmd) + '&set=' + encodeURIComponent(ms.set);
  if (motionSkeletonOverride) q += '&skel=' + encodeURIComponent(motionSkeletonOverride);
  if ($<HTMLInputElement>('groupToggle').checked) {
    q += '&merge=1';
    const vis = visibleSlotParts();
    if (vis && vis.length) q += '&parts=' + encodeURIComponent(vis.join(','));
  }
  const btn = $<HTMLButtonElement>('exportGlb');
  const old = btn.textContent;
  btn.textContent = '…';
  btn.disabled = true;
  try {
    const r = await fetch(q);
    if (!r.ok) {
      const t = await r.text();
      alert('GLB 導出失敗：' + t.slice(0, 300));
      return;
    }
    const blob = await r.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (nm.replace(/\.X$/i, '') + (ms ? '-' + ms.set : '') + '.glb').replace(/[^A-Za-z0-9_.-]/g, '_');
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) {
    alert('GLB 導出錯誤：' + String(e));
  } finally {
    btn.textContent = old;
    btn.disabled = false;
  }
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
