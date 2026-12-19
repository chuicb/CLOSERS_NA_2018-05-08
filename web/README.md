# CLOSERS NA 2018-05-08 — TypeScript/Bun Asset Explorer

A TypeScript port of the Python decoding tools (`tools/*.py`) plus a Bun server and a
three.js browser viewer for the Closers NA 2018-05-08 client dumps.

## Run

```sh
cd web
npm i                      # installs bun, typescript (7.1), three, @types/*
bun run dev                # bun run src/server/index.ts  → http://0.0.0.0:5173
bun test                   # 14 parity/unit tests
bun run typecheck          # tsc --noEmit -p tsconfig.json
bun run build              # bundle client → dist/main.js
```

The server binds `0.0.0.0:5173` and is safe behind a preview proxy (all asset
requests are relative `/api/...` URLs).

## Layout

| path | contents |
| --- | --- |
| `src/core/` | full decoder stack, no I/O: `sboxes/seed/nkseed` (SEED-CBC + NKSeed payload), `cmf` (DAT/UNC container), `deflate`, `xdeflate` (custom inflate for `.X` chunks), `xmesh` (`.X` bzip zlib chunking), `xparse` (D3DX binary/text `.X` parser), `xmd` (CLOSERS_XMD_0001), `lua51` (chunk parser), `luaData` (Lua 5.1 mini-VM → JSON). |
| `src/server/index.ts` | Bun HTTP server + asset APIs. |
| `src/client/` | three.js viewer (`main.ts`) and DDS DXT1/3/5 decoder (`dds.ts`). |
| `public/` | `index.html`, `app.css`. |
| `test/` | `cmf`, `xmesh` (DAT55 FOOT.X xdeflate fallback), `xmd_lua`, `parity` (40 `.X`, 30 `.XMD`, 20 LUA vs the Python reference). |

## HTTP API

| endpoint | description |
| --- | --- |
| `GET /api/health` | `{ok, files, scripts}` |
| `GET /api/exts` | asset counts per extension across DAT + SCRIPT_PACK |
| `GET /api/list?q=&ext=&limit=&offset=` | searchable asset list (`name, ext, raw, dat, src`) |
| `GET /api/asset?name=<name>` | decode a single asset; see below |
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
* `.XMD`: lists animation sets (name, duration `value_f32`, key counts, `v40`/`v28` record
  sizes). `.LUA`: shows top-level globals and shapes.

## Notes / limits

* `src/core/deflate.ts` imports `node:zlib`; it is used only server-side, so the client
  bundle contains only `three`, `OrbitControls` and `dds.ts`.
* XMD v28 (7 floats) = `[qx,qy,qz,qw, tx,ty,tz]` per bone; v40 (10 floats) =
  `[qx,qy,qz,qw, sx,sy,sz, tx,ty,tz]` for rigid/weapon sets. Bone order follows the `.X`
  frame traversal.
* `tools/xglb.py` (GLB export) is not implemented; the viewer works from the JSON scene
  representation.
