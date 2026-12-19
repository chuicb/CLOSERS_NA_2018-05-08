// World scene (`WORLD_TEMPLET`) extraction from the Lua data dump of `WI_*.LUA`.
// A world lists placed objects (`m_vecWorldObjData`), sky domes (`m_SkyData`)
// and a plan map reference. See docs/06-worlds.md.

export interface WorldPlacement {
  meshName: string;
  /** m_Matrix.Move (world-space translation, D3DX left-handed units) */
  move: [number, number, number];
  /** m_Matrix.RotateDegree (degrees, applied X, Y, Z) */
  rotateDeg: [number, number, number];
  /** m_Matrix.Scale (defaults to 1,1,1) */
  scale: [number, number, number];
  layer: string | null;
  priority: string | null;
  lightColor: [number, number, number] | null;
  alphaObject: boolean;
  cameraHide: boolean;
  billboard: string | null;
  lightMap: string | null;
  xeXet: string | null;
  rotateSpeed: number | null;
  isSky: boolean;
}

export interface WorldNode {
  id: string;
  name: string | null;
  planMapLua: string | null;     // m_PlanMap (e.g. DI_..._PLAN_MAP.lua)
  planMapLuaResolved: string | null; // same with .lua -> .LUA when the asset exists
  planMapMeshes: string[];       // m_PlanMapData[].m_MeshName
  startingPos: [number, number, number] | null;
  bgm: string | null;
  fog: { color: number[]; enable: boolean; startX: number; endX: number; startY: number; endY: number } | null;
  light: {
    worldPos: [number, number, number] | null;
    worldAmbient: number[];
    worldSpecular: number[];
    hdrPower: number | null;
    hdrBright: number | null;
    depthMax: number | null;
  } | null;
  placements: WorldPlacement[];
  stats: { objects: number; missingMeshes: string[]; sky: number; layers: string[] };
}

type V3 = [number, number, number];

function num(v: unknown, d = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

function vec3(v: unknown, d: V3): V3 {
  if (Array.isArray(v) && v.length >= 3) return [num(v[0], d[0]), num(v[1], d[1]), num(v[2], d[2])];
  return [d[0], d[1], d[2]];
}

function vecN(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => num(x));
}

function optVec3(v: unknown): V3 | null {
  if (!Array.isArray(v) || v.length < 3) return null;
  if (typeof v[0] !== 'number') return null;
  return [num(v[0]), num(v[1]), num(v[2])];
}

function matrixOf(m: unknown): { move: V3; rot: V3; scale: V3 } {
  const o = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
  return {
    move: vec3(o.Move, [0, 0, 0]),
    rot: vec3(o.RotateDegree, [0, 0, 0]),
    scale: vec3(o.Scale, [1, 1, 1]),
  };
}

function placementFrom(raw: unknown, isSky: boolean): WorldPlacement | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const meshName = isSky ? o.m_DomeMeshName : o.m_MeshName;
  if (typeof meshName !== 'string' || !meshName) return null;
  const mm = matrixOf(o.m_Matrix);
  const add = o.m_AddMatrix && typeof o.m_AddMatrix === 'object' && Object.keys(o.m_AddMatrix as object).length
    ? matrixOf(o.m_AddMatrix) : null;
  const lightColor = Array.isArray(o.m_LightColor) ? vecN(o.m_LightColor).slice(0, 3) as V3 : null;
  return {
    meshName,
    move: mm.move,
    rotateDeg: add ? [mm.rot[0] + add.rot[0], mm.rot[1] + add.rot[1], mm.rot[2] + add.rot[2]] : mm.rot,
    scale: add ? [mm.scale[0] * add.scale[0], mm.scale[1] * add.scale[1], mm.scale[2] * add.scale[2]] : mm.scale,
    layer: typeof o.m_Layer === 'string' ? o.m_Layer : null,
    priority: typeof o.m_PriorityType === 'string' ? o.m_PriorityType : null,
    lightColor,
    alphaObject: o.m_bAlphaObject === true || o.m_bAlphaObject === 1,
    cameraHide: o.m_CameraHide === true || o.m_CameraHide === 1,
    billboard: mm && (o.m_Matrix as Record<string, unknown> | undefined)?.m_BillBoardType
      ? String((o.m_Matrix as Record<string, unknown>).m_BillBoardType) : null,
    lightMap: typeof o.m_LightMapName === 'string' ? o.m_LightMapName : null,
    xeXet: typeof o.m_TexChangeXETName === 'string' ? o.m_TexChangeXETName : null,
    rotateSpeed: typeof o.m_RotateSpeed === 'number' ? o.m_RotateSpeed : null,
    isSky,
  };
}

/**
 * Extract a world from a Lua data dump `{ WORLD_TEMPLET: {...} }`.
 * `exists` (optional) resolves the lower-case `.lua` plan map references against
 * the archive's upper-case asset names and filters placements whose mesh is absent.
 */
export function parseWorld(luaData: unknown, exists?: (name: string) => boolean): WorldNode | null {
  if (!luaData || typeof luaData !== 'object') return null;
  const wt = (luaData as Record<string, unknown>).WORLD_TEMPLET;
  if (!wt || typeof wt !== 'object') return null;
  const o = wt as Record<string, unknown>;
  const id = typeof o.m_WorldID === 'string' ? o.m_WorldID : '';
  const placements: WorldPlacement[] = [];
  const missing: string[] = [];
  const objList = Array.isArray(o.m_vecWorldObjData) ? o.m_vecWorldObjData : [];
  for (const e of objList) {
    const p = placementFrom(e, false);
    if (!p) continue;
    if (exists && !exists(p.meshName)) { missing.push(p.meshName); continue; }
    placements.push(p);
  }
  let sky = 0;
  const skyData = o.m_SkyData as Record<string, unknown> | undefined;
  if (skyData && Array.isArray(skyData.m_vecDomeData)) {
    for (const e of skyData.m_vecDomeData) {
      const p = placementFrom(e, true);
      if (!p) continue;
      if (exists && !exists(p.meshName)) { missing.push(p.meshName); continue; }
      placements.push(p);
      sky++;
    }
  }
  const planObj = Array.isArray(o.m_PlanMapData) ? o.m_PlanMapData : [];
  const planMapMeshes: string[] = [];
  for (const e of planObj) {
    if (e && typeof e === 'object' && typeof (e as Record<string, unknown>).m_MeshName === 'string') {
      planMapMeshes.push((e as Record<string, unknown>).m_MeshName as string);
    }
  }
  const pmRaw = typeof o.m_PlanMap === 'string' ? o.m_PlanMap : null;
  let pmResolved: string | null = null;
  if (pmRaw) {
    const cand = pmRaw.replace(/\.lua$/i, '.LUA');
    pmResolved = cand;
    if (exists) {
      // Some references use the .lua spelling and a few miss the _MAP suffix.
      const tries = [cand, cand.replace(/_PLAN_MAP\.LUA$/i, '_PLANMAP.LUA'), cand.replace(/_PLANMAP\.LUA$/i, '_PLAN_MAP.LUA')];
      pmResolved = tries.find((t) => exists(t)) ?? cand;
    }
  }
  const fogRaw = o.m_FogData as Record<string, unknown> | undefined;
  const fog = fogRaw && typeof fogRaw === 'object' ? {
    color: vecN(fogRaw.m_Color_255),
    enable: fogRaw.m_bEnable === true || fogRaw.m_bEnable === 1,
    startX: num(fogRaw.m_fStartX), endX: num(fogRaw.m_fEndX),
    startY: num(fogRaw.m_fStartY), endY: num(fogRaw.m_fEndY),
  } : null;
  const ld = o.m_LightData as Record<string, unknown> | undefined;
  let light: WorldNode['light'] = null;
  if (ld && typeof ld === 'object') {
    const lw = (ld.m_LightParamWorld ?? {}) as Record<string, unknown>;
    light = {
      worldPos: optVec3(lw.m_LightPos),
      worldAmbient: vecN(lw.m_AmbientColor),
      worldSpecular: vecN(lw.m_SpecularColor),
      hdrPower: typeof ld.m_fHDRPower === 'number' ? ld.m_fHDRPower : null,
      hdrBright: typeof ld.m_fHDRBright === 'number' ? ld.m_fHDRBright : null,
      depthMax: typeof ld.m_fDepthMax === 'number' ? ld.m_fDepthMax : null,
    };
  }
  const layers = Array.from(new Set(placements.map((p) => p.layer).filter((x): x is string => !!x))).sort();
  return {
    id,
    name: typeof o.m_WorldName === 'string' ? o.m_WorldName : null,
    planMapLua: pmRaw,
    planMapLuaResolved: pmResolved,
    planMapMeshes,
    startingPos: optVec3(o.m_TestMapStartingPos),
    bgm: typeof o.m_BGMName === 'string' ? o.m_BGMName : null,
    fog, light,
    placements,
    stats: { objects: placements.filter((p) => !p.isSky).length, missingMeshes: missing, sky, layers },
  };
}
