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

function animate() {
  requestAnimationFrame(animate);
  if ($<HTMLInputElement>('autoRotate').checked) {
    const g = contentRoot;
    if (g) g.rotation.y += 0.006;
  }
  controls.update();
  renderer.render(scene, camera);
}

// ---------- scene content --------------------------------------------------
const contentRoot = new THREE.Group();
scene.add(contentRoot);

function clearContent() {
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

interface VScene {
  name: string;
  format: string;
  meshes: {
    name: string; frame: string; vertices: number[]; faces: number[][];
    normals?: number[]; uvs?: number[]; materialIndex?: number[]; texture?: string | null;
    skin?: { node: string; indices: number[]; weights: number[] }[];
  }[];
  frames: { name: string; parent: number | null; matrix: number[] }[];
  materials: { color: number[]; power: number | null; texture: string | null }[];
}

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

async function showX(sceneData: VScene, name: string, container: string) {
  clearContent();
  currentTexCache = new Map();
  // Build frame hierarchy
  const frameObjs: THREE.Object3D[] = [];
  for (const f of sceneData.frames) {
    const o = new THREE.Object3D();
    o.name = f.name;
    o.matrixAutoUpdate = false;
    o.matrix.copy(frameMatrixToThree(f.matrix));
    frameObjs.push(o);
  }
  for (let i = 0; i < sceneData.frames.length; i++) {
    const p = sceneData.frames[i].parent;
    if (p !== null && p >= 0 && p < frameObjs.length) frameObjs[p].add(frameObjs[i]);
    else contentRoot.add(frameObjs[i]);
  }

  let totalV = 0, totalF = 0;
  let box = new THREE.Box3();
  for (const m of sceneData.meshes) {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(m.vertices);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    if (m.normals && m.normals.length === m.vertices.length) {
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(m.normals), 3));
    }
    if (m.uvs && m.uvs.length === (m.vertices.length / 3) * 2) {
      geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(m.uvs), 2));
    }
    // triangulate faces (fan for >3)
    const idx: number[] = [];
    for (const f of m.faces) {
      for (let k = 1; k + 1 < f.length; k++) idx.push(f[0], f[k], f[k + 1]);
    }
    geo.setIndex(idx);
    if (!m.normals || m.normals.length !== m.vertices.length) geo.computeVertexNormals();
    geo.computeBoundingBox();
    if (geo.boundingBox) box.union(geo.boundingBox);

    // materials: use per-face materialIndex if present with multiple materials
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
    // attach to the frame named by m.frame (fallback: root)
    const hostName = m.frame;
    const host = frameObjs.find((o) => o.name === hostName) ?? null;
    (host ?? contentRoot).add(meshObj);
    totalV += m.vertices.length / 3;
    totalF += m.faces.length;
  }

  // Camera fit
  fitCamera(box);
  $('info').textContent = `${sceneData.meshes.length} meshes · ${totalV} verts · ${totalF} faces · ${sceneData.frames.length} frames · ${container}`;
  $('overlay').querySelector('#title')!.textContent = name;
  $('overlay').querySelector('#meta')!.textContent = `format=${sceneData.format} · container=${container}`;

  // detail panel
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

(async () => {
  await refreshExts();
  listState.q = '';
  await refreshList(true);
  animate();
})();
