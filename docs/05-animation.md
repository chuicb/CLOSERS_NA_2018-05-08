# 05 — Skeletal Animation (`.X` skin + `.XMD` clips)

This document records the animation/skinning layout discovered while wiring the
TypeScript viewer, verified by `web/test/anim.test.ts` and the `oneskin` probe.

## 1. `.X` skin data

* `SkinWeights` (binary template) body: `transformNodeName` (string),
  `nWeights` (DWORD), `vertexIndices` (DWORD[nWeights]), `weights` (FLOAT[nWeights]),
  **`matrixOffset` (Matrix4x4 = 16 floats appended to the weights float list)**.
  `xparse.ts` splits them: `weights = fl[0..n]`, `matrixOffset = fl[n..n+16]`.
  (The text template spells the fields out; the binary form appends the matrix
  directly after the weights.)
* `matrixOffset` is stored in **D3DX row-vector convention** (`v' = v * M`,
  translation in `m[12..14]`), same as `FrameTransformMatrix`.
* Skinning formula at bind pose, with `W_bone` the world matrix of the named
  frame (`W = L * W_parent`):

  ```
  v_out = Σ_i w_i · (v · matrixOffset_i · W_bone_i)
  ```

  For a rigid (single-bone) part — e.g. `300000101_…WEAPON.X` (`BIP01_PROP1`) and
  `300000102_…HAIR.X` (`BIP01_HEAD`) — `matrixOffset · W_bone` equals exactly the
  world matrix of the frame hosting the mesh (`W_A01`, `STRIKER_BASIC_HAIR01`),
  so the mesh renders in model space at bind pose. Multiple `SkinWeights` blocks per
  mesh are normal (one per bone, e.g. 18 blocks / 590 verts on the Striker upbody,
  max 3 influences, weights sum to 1.0).
* `XSkinMeshHeader` = `[maxSkinWeightsPerVertex, maxSkinWeightsPerFace, bonesPerFace]`.
* Frame hierarchies of the part `.X` files match the companion `MOTION_*.X`
  skeleton: all shared frame names have identical parents; the skeleton adds
  `WSM_*`, `SHADOW_*`, `ATTACK_SPHERE_*`, `COLLISION_SPHERE_*` helper frames.

## 2. `.XMD` key layout

* Header `u32[0]` = **bone count** (122 for `MOTION_STRIKER.XMD`).
* Each set: `name_a`, `name_b`, `value_f32` = clip duration (s), `flag`, optional
  set-level `vec40` (empty in all sampled files), `nkeys` × key:
  `time_u32` (float bits, seconds) + `v40` list + `v28` list.
* Per-bone record sizes:
  * `v28` (7 floats): `[qx, qy, qz, qw, tx, ty, tz]`
  * `v40` (10 floats): `[qx, qy, qz, qw, sx, sy, sz, tx, ty, tz]` (rigid/weapon
    sets, e.g. `RABBITMAN_3.XMD`, `…WEAPON_ANI.XMD`)
* **Record order = lexicographic sort of the skeleton's frame names**
  (`sorted(frameNames)`) — *not* frame traversal order. Verified on
  `MOTION_STRIKER.X` (122/122 bones: translation match 122/122, rotation 122/122
  for `_DEFAULT`), `…WITCH_…WEAPON_ANI.X` (8/8) and `RABBITMAN_3.X` (10/10).
* **Quaternion convention**: the stored quat `(x, y, z, w)` produces the
  column-vector rotation matrix `R`; the D3DX row-vector local matrix is `Rᵀ`
  with the translation in row 3. Building `M` that way makes `_DEFAULT` reproduce
  the `.X` bind local matrices to <1e-3 across all 122 bones.
* `_DEFAULT` = rest pose (1 key). Other sets are real clips: `ASTAND` 32 keys /
  2.13 s, `IDLE` 119 keys / 7.93 s, `RUN` 9 keys / 0.60 s, `WALK` 18 / 1.17 s.

## 3. Motion tables (`DAT/SCRIPT_PACK.CMF` → `XMD_TABLE.LUA`)

* `m_mapXMDTable`: `[unitType, XLT_state, [XMD names]]` — 13 unit types
  (`GUST_USER_STRIKER`, …), 104 rows. `GUST_USER_STRIKER` has 8 states
  (`XLT_DEFAULT`→`MOTION_STRIKER.XMD`, `XLT_GAME_DUNGEON`→`MOTION_STRIKER_ATTACK.XMD`
  + `_DAMAGE`/`_SKILL`/…).
* `m_mapXMDTableByMotionFileName`: `[skeletonX, XLT_state, [XMD names]]` — 165 rows,
  293 distinct XMDs (`MOTION_STRIKER.XMD` ↔ `MOTION_STRIKER.X`). 1,035 peripheral
  avatar/accessory XMDs are not in the tables (they pair with their own `*_ANI.X`).
* `m_mapStateChangeTable`: `[GSI_state, XLT_state]`.
* Unit type for a part is derived from the name after the numeric prefix
  (`300000102_GUST_USER_STRIKER_BASIC_…` → `GUST_USER_STRIKER`).

## 4. Viewer / server implementation

* Server (`web/src/server/index.ts`):
  * `GET /api/motions?name=<X>` → `{ unit, motions: [{ xmd, x, state, group }] }`
    (unit-table rows for the part's unit + byFile rows for an exact X match).
  * `GET /api/anim?xmd=<name>` → `{ sets: [{ name, duration, keys, bones }], bones }`.
  * `GET /api/anim?xmd=<name>&set=<set>&ref=<X>` → `{ nkeys, nbones, duration,
    boneNames, times (base64 f32), tracks (base64 f32, [key][bone][7]) }`.
    `boneNames` is the lexicographic frame list of the skeleton `.X` found via the
    byFile table (or the `ref` X).
  * `.X` scene JSON now includes `skin[].offset` (`matrixOffset`).
* Client (`web/src/client/main.ts`):
  * `applyAnimation(time)` evaluates the clip (shared `src/shared/skin.ts`
    row-vector helpers), builds local→world, converts world matrices to three's
    column-vector form and CPU-skins each skinned mesh
    (`boneMat[s] = matrixOffset · W_bone`; world-space vertex output; meshes
    parented to `contentRoot`). Frame objects are also attached flat and driven
    with world matrices so non-skinned meshes follow.
  * The `#animctrl` select lists the part's motions (first 12 XMDs → all sets);
    `▶/❚❚` toggles playback; time cursor shown as `t / duration`.
  * Bind pose is applied via the skinning path at load (`applyAnimation(0)`) so
    weapon/rigid parts land in model space; camera fit uses the skinned bbox.

## 5. Character part groups

* Sibling part `.X` files share a 9-digit id prefix up to the last digit
  (`30000010x` = `GUST_USER_STRIKER_BASIC`) and the `..._EP_AVATAR_...` name
  middle; the trailing token is the slot: `WEAPON` (id digit 1), `DEFENCE_HAIR`
  (2), `DEFENCE_FACE` (3), `DEFENCE_UPBODY` (4), `DEFENCE_LOWBODY` (5),
  `DEFENCE_FOOT` (6), `DEFENCE_HAND` (7), `ONE_PIECE` (8) and `*_ALPHA`
  variants of the same slots. Group sizes across the dump: 1,978 singletons,
  152×2, 144×3, 376×4, 1,540×5, 804×6, 56×7, 72×8, 27×9, 10×10.
* Shared frame names in every part `.X` have **identical local matrices** to the
  companion `MOTION_*.X` skeleton (max diff 0.0001 over 113 shared frames), so
  the skeleton's world matrices can drive all parts.
* `src/shared/parts.ts` implements `parsePartName` / `selectParts`;
  `GET /api/parts?name=<X>` returns `{ group, parts: [{ name, slot, kind }] }`
  ordered by slot.
* Viewer "角色拼合" toggle (default on): selecting a part .X loads up to 10
  sibling parts, builds the skeleton from the first `MOTION_*.X` found in the
  part's motion table (`/api/motions` → `motions[i].x`), CPU-skins all parts and
  drives them with the same clip. `/api/anim` accepts `&skel=<MOTION_X>` so the
  track `boneNames` come from the shared skeleton.
* Motion dropdown is grouped by `.XMD` (`<optgroup>`), lists every set of every
  motion of the unit, and only fetches tracks when a set is chosen (~30 ms per
  XMD to parse server-side even for the 4.7 MB `MOTION_STRIKER_SKILL.XMD`).

## 6. GLB export (`tools/xglb.py`)

`tools/xglb.py OUT.glb <PART.X> [MOTION.XMD [SET]] [--skeleton MOTION.X] [--merge B.X,C.X]`
writes a binary glTF 2.0 file:

* **Conversion**: a D3DX row-vector matrix stored row-major has the same array
  layout as its transpose stored column-major, so no transposition is needed
  (`row_to_col` is the identity). Because the source is DirectX left-handed, a
  Z mirror `S = diag(1,1,-1)` is applied to joint local matrices, IBMs and
  animation TRS (`S * M * S`), and triangle winding is reversed.
* **Skin**: vertices stay in mesh-local space. Every frame of the companion
  `MOTION_*.X` becomes a joint; for each skinned mesh the IBM of a joint is the
  column-form of that mesh's `SkinWeights.matrixOffset` (other joints identity).
  This makes glTF's `world(joint) * IBM * v` equal D3DX's
  `v * matrixOffset * W_bone`. Verified frame-exact on `MOTION_STRIKER.XMD RUN`
  key 4 (max abs error 1.2e-5 over 18 bones for the Striker upbody; 1.1e-5 over
  `BIP01_HEAD` for the hair), and GLTFLoader (three r187) loads the files with
  the expected 244 channel tracks.
* **Animation**: the sorted-bone key order maps each XMD record to the joint
  with the matching name; translation + rotation channels per driven bone, keyed
  by the XMD `time` floats (LINEAR interpolation).
* **Textures**: `.png` embedded as-is, `.dds` DXT1/3/5 first mip decoded to RGBA
  and re-encoded as PNG (stdlib `zlib`).
* **Multi-part merge (`--merge`)**: extra `.X` parts are loaded into the same
  document. All parts share one union frame hierarchy: when a `MOTION_*.X`
  skeleton is given the joint list is exactly its frames (122 for Striker), and
  parts contribute only frames outside that set; otherwise the joint list is the
  union of all part frames. Each mesh keeps its own skin (IBM = its own
  `matrixOffset`), mesh nodes are named `part/mesh`, and all parts are driven by
  the same single animation. A full Striker BASIC character (hair + weapon +
  upbody + lowbody + foot + hand) exports as 9 meshes / 9 skins / 1 animation
  (`--merge` test in `web/test/xglb.test.ts`).
* **Server**: `GET /api/export.glb?name=<X>[&xmd=&set=&skel=][&merge=1][&parts=A.X,B.X]`
  spawns the script and streams the file; `merge=1` adds every sibling part from
  `/api/parts`, an explicit `parts=` list overrides it (the viewer's "角色拼合"
  toggle, on by default, sends `merge=1`; its per-slot checkboxes then send
  `parts=` with only the ticked parts). Tests: `web/test/xglb.test.ts` (6 cases)
  and `web/test/api.test.ts` (3 cases).
