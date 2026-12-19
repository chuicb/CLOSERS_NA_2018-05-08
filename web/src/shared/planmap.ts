// PlanMap (`m_PlanMapData`) extraction: turns the Lua table dumped from
// `*_PLANMAP.LUA` / `*_PLAN_MAP.LUA` into plain geometry arrays for the viewer.
// See docs/04-planmap.md for the schema (1-based VertexList dict, 0-based
// TriangleList ids where a missing `m_IdN` field means 0, wrapped CP vectors).

export interface PlanMapPlane {
  name: string;
  stageId: string;
  vertices: [number, number, number][];
  triangles: [number, number, number][];
  variables: Record<string, number>;
  boundingRect: number[][] | null;
}

export interface PlanMapNode {
  id: number | null;
  pos: [number, number, number] | null;
  nextIds: number[];
  beforeIds: number[];
  nextPos: [number, number, number][];
  dirNext: [number, number, number][];
  dirDegreeNext: [number, number, number][];
}

export interface PlanMapRoute {
  name: string;
  points: [number, number, number][];
}

export interface PlanMap {
  checkpoints: PlanMapNode[];
  planes: PlanMapPlane[];
  routes: PlanMapRoute[];
  stats: {
    checkpoints: number; planes: number; routes: number;
    vertices: number; triangles: number; stages: string[];
    min: [number, number, number] | null; max: [number, number, number] | null;
  };
}

type Vec3 = [number, number, number];

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function toVec3(v: unknown): Vec3 | null {
  if (!Array.isArray(v) || v.length < 3) return null;
  const [x, y, z] = v;
  if (!isNum(x) || !isNum(y) || !isNum(z)) return null;
  return [x, y, z];
}

/** Lua table `{ k1: v1, k2: v2, ... }` → list of values in numeric key order. */
function entries(t: unknown): unknown[] {
  if (Array.isArray(t)) return t;
  if (!t || typeof t !== 'object') return [];
  const o = t as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b));
  const out: unknown[] = [];
  for (const k of keys) out.push(o[k]);
  return out;
}

function countOf(t: unknown, key: string): number {
  if (Array.isArray(t)) return t.length;
  if (!t || typeof t !== 'object') return 0;
  const o = t as Record<string, unknown>;
  const c = o[key];
  if (isNum(c)) return c;
  return entries(t).length;
}

/** Unwrap `[{ m_vecPosNext: [x,y,z] }, ...]` (also tolerates bare vectors). */
function wrappedVecs(t: unknown): Vec3[] {
  const out: Vec3[] = [];
  for (const e of entries(t)) {
    if (!e || typeof e !== 'object') continue;
    // single-key wrapper object; pick its first array value
    let vec: Vec3 | null = null;
    for (const k of Object.keys(e as Record<string, unknown>)) {
      const cand = (e as Record<string, unknown>)[k];
      vec = toVec3(cand);
      if (vec) break;
    }
    if (vec) out.push(vec);
  }
  return out;
}

function intList(t: unknown): number[] {
  const out: number[] = [];
  for (const e of entries(t)) if (isNum(e)) out.push(e);
  return out;
}

function idOf(t: Record<string, unknown>): number {
  const v = t.m_Id1 ?? 0;
  return isNum(v) ? v : 0;
}

function parsePlane(raw: unknown): PlanMapPlane | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const vl = o.VertexList;
  const tl = o.TriangleList;
  const nV = countOf(vl, 'VertexCount');
  const nT = countOf(tl, 'TriangleCount');
  const vertices: Vec3[] = [];
  if (vl && typeof vl === 'object' && !Array.isArray(vl)) {
    for (let i = 1; i <= nV; i++) {
      const item = (vl as Record<string, unknown>)[String(i)] as Record<string, unknown> | undefined;
      const v = toVec3(item?.m_Vertex);
      vertices.push(v ?? [0, 0, 0]);
    }
  }
  const triangles: [number, number, number][] = [];
  if (tl && typeof tl === 'object' && !Array.isArray(tl)) {
    for (let i = 1; i <= nT; i++) {
      const item = (tl as Record<string, unknown>)[String(i)] as Record<string, unknown> | undefined;
      if (!item || typeof item !== 'object') continue;
      // Missing m_IdN means 0 (Lua table constructor omits default 0 fields).
      const a = idOf({ m_Id1: item.m_Id1 });
      const b = idOf({ m_Id1: item.m_Id2 });
      const c = idOf({ m_Id1: item.m_Id3 });
      if (a < vertices.length && b < vertices.length && c < vertices.length) triangles.push([a, b, c]);
    }
  }
  const vars: Record<string, number> = {};
  if (o.Variables && typeof o.Variables === 'object') {
    for (const [k, v] of Object.entries(o.Variables as Record<string, unknown>)) if (isNum(v)) vars[k] = v;
  }
  const br = o.MeshBoundingRect;
  let boundingRect: number[][] | null = null;
  if (br && typeof br === 'object') {
    const vals: number[][] = [];
    for (const k of ['m_Left', 'm_Right', 'm_Top', 'm_Bottom']) {
      const v = toVec3((br as Record<string, unknown>)[k]);
      if (v) vals.push(v);
    }
    if (vals.length) boundingRect = vals;
  }
  return {
    name: typeof o.m_Name === 'string' ? o.m_Name : '',
    stageId: typeof o.m_StageID === 'string' ? o.m_StageID : '',
    vertices,
    triangles,
    variables: vars,
    boundingRect,
  };
}

function parseCheckpoint(raw: unknown): PlanMapNode | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  return {
    id: isNum(o.m_CPID) ? o.m_CPID : null,
    pos: toVec3(o.m_Pos),
    nextIds: intList(o.m_vecCPIDNext),
    beforeIds: intList(o.m_vecCPIDBefore),
    nextPos: wrappedVecs(o.m_vecPosNext),
    dirNext: wrappedVecs(o.m_vecDirVecNext),
    dirDegreeNext: wrappedVecs(o.m_vecDirDegreeNext),
  };
}

/** Extract a PlanMap from a Lua data dump `{ m_PlanMapData: {...} }`. */
export function parsePlanMap(luaData: unknown): PlanMap | null {
  if (!luaData || typeof luaData !== 'object') return null;
  const pm = (luaData as Record<string, unknown>).m_PlanMapData;
  if (!pm || typeof pm !== 'object') return null;
  const o = pm as Record<string, unknown>;
  const checkpoints: PlanMapNode[] = [];
  for (const e of entries(o.m_mapCheckPoint)) {
    const c = parseCheckpoint(e);
    if (c) checkpoints.push(c);
  }
  const planes: PlanMapPlane[] = [];
  for (const e of entries(o.m_mapCollisionPlane)) {
    const p = parsePlane(e);
    if (p && p.vertices.length) planes.push(p);
  }
  const routes: PlanMapRoute[] = [];
  for (const e of entries(o.m_mapRoute)) {
    if (!e || typeof e !== 'object') continue;
    const ro = e as Record<string, unknown>;
    const pts: Vec3[] = [];
    for (const pp of entries(ro.m_vecPos)) {
      const v = toVec3(pp);
      if (v) pts.push(v);
    }
    routes.push({ name: typeof ro.m_Name === 'string' ? ro.m_Name : '', points: pts });
  }
  const stages = Array.from(new Set(planes.map((p) => p.stageId))).filter(Boolean).sort();
  let vertices = 0, triangles = 0;
  let min: Vec3 | null = null, max: Vec3 | null = null;
  const grow = (v: Vec3) => {
    if (!min || !max) { min = [v[0], v[1], v[2]]; max = [v[0], v[1], v[2]]; return; }
    if (v[0] < min[0]) min[0] = v[0]; if (v[1] < min[1]) min[1] = v[1]; if (v[2] < min[2]) min[2] = v[2];
    if (v[0] > max[0]) max[0] = v[0]; if (v[1] > max[1]) max[1] = v[1]; if (v[2] > max[2]) max[2] = v[2];
  };
  for (const p of planes) {
    vertices += p.vertices.length;
    triangles += p.triangles.length;
    for (const v of p.vertices) grow(v);
  }
  for (const c of checkpoints) if (c.pos) grow(c.pos);
  for (const r of routes) for (const v of r.points) grow(v);
  return {
    checkpoints, planes, routes,
    stats: { checkpoints: checkpoints.length, planes: planes.length, routes: routes.length, vertices, triangles, stages, min, max },
  };
}
