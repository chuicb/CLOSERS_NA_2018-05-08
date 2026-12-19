# CLOSERS NA 2018-05-08 — TypeScript/Bun Asset Explorer

A TypeScript port of the Python decoding tools (`tools/*.py`) plus a Bun server and a
three.js browser viewer for the Closers NA 2018-05-08 client dumps.

## Run

```sh
cd web
npm i                      # installs bun, typescript (7.1), three, @types/*
bun run dev                # bun run src/server/index.ts  → http://0.0.0.0:5173
bun test                   # 38 unit/parity tests
bun run typecheck          # tsc --noEmit -p tsconfig.json
bun run build              # bundle client → dist/main.js
```

The server binds `0.0.0.0:5173` and is safe behind a preview proxy (all asset
requests are relative `/api/...` URLs).

## Layout

| path | contents |
| --- | --- |
| `src/core/` | full decoder stack, no I/O: `sboxes/seed/nkseed` (SEED-CBC + NKSeed payload), `cmf` (DAT/UNC container), `deflate`, `xdeflate` (custom inflate for `.X` chunks), `xmesh` (`.X` bzip zlib chunking), `xparse` (D3DX binary/text `.X` parser), `xmd` (CLOSERS_XMD_0001), `lua51` (chunk parser), `luaData` (Lua 5.1 mini-VM → JSON). |
| `src/shared/skin.ts` | pure D3DX row-vector matrix / quaternion / clip-sampling helpers shared by client and tests. |
| `src/shared/parts.ts` | character part-set grouping (`parsePartName`, `selectParts`). |
| `src/shared/planmap.ts` | `m_PlanMapData` extraction (`parsePlanMap`: collision planes → triangles, checkpoints → nodes/edges, routes → polylines, bounds/stats). |
| `src/shared/world.ts` | `WORLD_TEMPLET` extraction (`parseWorld`: placed scene objects + sky domes with Move/RotateDegree/Scale, layers, planmap refs, fog/light). |
| `src/server/index.ts` | Bun HTTP server + asset APIs. |
| `src/client/` | three.js viewer (`main.ts`) and DDS DXT1/3/5 decoder (`dds.ts`). |
| `public/` | `index.html`, `app.css`. |
| `test/` | `cmf`, `xmesh` (DAT55 FOOT.X xdeflate fallback), `xmd_lua`, `parity` (40 `.X`, 30 `.XMD`, 20 LUA vs the Python reference), `anim` (XMD bone order, bind-pose quats, `matrixOffset` skinning, helper math), `xglb` (GLB export structure, skin matrices, `--merge`), `api` (`animFor` strict set lookup, `partsForX`), `planmap` (`m_PlanMapData` → geometry, routes, bounds), `world` (`WORLD_TEMPLET` placements, sky, planmap resolution). |

## HTTP API

| endpoint | description |
| --- | --- |
| `GET /api/health` | `{ok, files, scripts}` |
| `GET /api/list?q=&ext=&limit=&offset=` | searchable asset list (`name, ext, raw, dat, src`) |
| `GET /api/asset?name=<name>` | decode a single asset; see below |
| `GET /api/motions?name=<X>` | unit type + XMD list for a part (from `XMD_TABLE.LUA`) |
| `GET /api/anim?xmd=<name>[&set=<set>&ref=<X>&skel=<MOTION_X>]` | set list, or sampled tracks (base64 f32 times + `[key][bone][7]` tracks); unknown `set` → 404 `{error:'set not found', sets}` |
| `GET /api/parts?name=<X>` | sibling character parts (`{ group, parts: [{ name, slot, kind }] }`) |
| `GET /api/planmap?name=<*_PLANMAP.LUA>` | decoded `m_PlanMapData` (`{ name, planmap: { checkpoints, planes, routes, stats } }`); 404 for non-planmap Lua |
| `GET /api/world?name=<WI_*.LUA>` | decoded `WORLD_TEMPLET` (`{ name, world: { id, bgm, planMap*, placements[{mesh, move, rotateDeg, scale, layer, …}], stats } }`); 404 for non-world Lua |
| `GET /api/export.glb?name=<X>[&xmd=&set=&skel=][&merge=1][&parts=A.X,B.X]` | runs `tools/xglb.py`, streams a binary `.glb` (meshes, skins, PNG textures, animation); `merge=1` adds all sibling character parts, `parts=` picks an explicit list |
| `GET /api/exts` | asset counts per extension across DAT + SCRIPT_PACK |
| `GET /` `/app.js` `/app.css` | viewer UI (client bundled on first request with `bun build`) |

`/api/asset` returns JSON for `.X` (`kind:"x"`, `container` = `bzip-binary` / `plain` /
`zlib-…`, `scene` with `meshes`, `frames`, `materials`), `.XMD` (`kind:"xmd"`, raw parsed
scene), `.LUA` (`kind:"lua"`, global-name → value tree), and raw bytes for `.DDS`, `.PNG`,
`.TGA`, `.BMP`, `.PSD`, `.OGG`. Other binary entries return a short summary.

## Viewer

* Search by name, filter by extension; click an entry to render it.
* `.X`: frames (with `FrameTransformMatrix`), meshes (triangulated, `MeshNormals`,
  `MeshTextureCoords`), materials (`MeshMaterialList` / `Material` / `TextureFilename`),
  PNG textures via `createImageBitmap` and DDS DXT1/3/5 via the built-in decoder.
  Skinning data (`SkinWeights`, `XSkinMeshHeader`) is parsed and reported but not
  animated. Camera auto-fits to the bounding box; wireframe / grid / auto-rotate toggles.
* "角色拼合" (part assembly, on by default) loads the sibling parts of the same
  outfit (`30000010x_…_EP_AVATAR_*` → HAIR/FACE/UPBODY/LOWBODY/FOOT/HAND/WEAPON)
  around the shared `MOTION_*.X` skeleton and animates them together.
* `*_PLANMAP.LUA` / `*_PLAN_MAP.LUA` (354 files): the Lua dump's `m_PlanMapData` is
  rendered in 3D — collision planes as translucent per-stage coloured triangles
  (with an edge overlay), checkpoints as spheres joined by their `Next` edges, and
  `m_mapRoute` polylines in cyan. Clicking the Lua entry in the list shows the map
  instead of the raw table summary; other `.LUA` files still show the globals list.
* `WI_*.LUA` worlds (425 `WORLD_TEMPLET` files, 23,290 placed objects): clicking one
  loads every `m_vecWorldObjData` + `m_SkyData` dome mesh, places it with
  `T(Move)·Rz·Ry·Rx·S(Scale)` in a group, overlays the referenced plan map when
  it resolves, and fits the camera to the whole scene. Missing meshes are counted
  and skipped. See `docs/06-worlds.md`.
* `.X`: skinned meshes are CPU-skinned every frame from the selected motion
  (`.XMD` sets listed in the bottom bar, `▶/❚❚` toggle, time readout). Bind pose is
  shown when no motion is selected. `.XMD`: lists animation sets (name, duration
  `value_f32`, key counts, `v40`/`v28` record sizes). `.LUA`: shows top-level globals
  and shapes.

## GLB export (`tools/xglb.py`)

```sh
python3 tools/xglb.py OUT.glb <PART.X> [MOTION.XMD [SET]] [--skeleton MOTION.X] [--merge B.X,C.X]
python3 tools/xglb.py --list-motions <PART.X>
```

* Self-contained Python (uses `tools/{cmf,xmesh,xparse,xmd,lua51,lua_data}.py`),
  no numpy. Reads assets straight from `DAT/`.
* Exports meshes (per-material primitives, NORMAL/TEXCOORD_0), PNG/OGG-free PNG
  textures (DDS DXT1/3/5 first mip transcoded to PNG), a skin (joints = every
  frame of the companion `MOTION_*.X`, inverse bind = `matrixOffset` of each
  bone that references the mesh), and a glTF animation (translation + rotation
  channels per driven bone, LINEAR, keyed on the original XMD times).
* Vertices stay in mesh-local space; glTF's `world(joint) * IBM * v` reproduces
  D3DX's `v * matrixOffset * W_bone`. Verified frame-exact against the D3DX
  reference (max error ~1e-5 on `MOTION_STRIKER RUN` key 4) for hair and upbody.
* Coordinates: D3DX left-handed (row-vector, row-major) -> glTF column-major
  without transposing the array, plus a Z mirror `S = diag(1,1,-1)` on node
  transforms / IBMs / animation TRS and reversed triangle winding. A D3DX
  row-vector matrix array has the same memory layout as its transposed
  column-vector matrix, so `row_to_col` is the identity.
* `--merge B.X,C.X` (or the server's `merge=1`) loads sibling character parts
  into one document: a shared skeleton (the `MOTION_*.X` frames when an
  animation is given, otherwise the union of the parts' frames), one skin per
  skinned mesh (each with its own `matrixOffset` IBMs), mesh nodes named
  `part/mesh`, and one animation driving every part. The Striker BASIC set
  exports as 9 meshes / 9 skins / 122 joints / 1 animation.
* The viewer's "導出 GLB" button calls `GET /api/export.glb` with the currently
  selected motion/set; when "角色拼合" is ticked (default) it also sends
  `merge=1` so the whole character is exported in one file. In 角色拼合 mode the
  control bar shows one checkbox per part slot (HAIR/FACE/UPBODY/…): unticking
  hides that part in the viewer and sends the remaining names as `parts=`, so
  the GLB contains only the ticked slots.

## Notes / limits

* `src/core/deflate.ts` imports `node:zlib`; it is used only server-side, so the client
  bundle contains only `three`, `OrbitControls` and `dds.ts`.
* XMD v28 (7 floats) = `[qx,qy,qz,qw, tx,ty,tz]` per bone; v40 (10 floats) =
  `[qx,qy,qz,qw, sx,sy,sz, tx,ty,tz]` for rigid/weapon sets. Records are ordered by
  **lexicographic frame name** of the companion `MOTION_*.X` skeleton, and the key quat
  is the column-vector rotation (D3DX row-vector local = Rᵀ). See
  `docs/05-animation.md` for the full write-up.
* `SkinWeights.matrixOffset` is parsed (16 floats appended after the weights in the
  binary template) and used as `matrixOffset · W_bone` in CPU skinning; verified
  against the mesh frame world matrix in `test/anim.test.ts`.
