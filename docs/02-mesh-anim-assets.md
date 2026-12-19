# 02 — 網格 (.X)、動畫 (.XMD) 與貼圖/音訊資源格式

狀態：**`.X`、`.XMD` 已完整破解並全量驗證**；貼圖/音訊為標準格式（zlib 或原樣儲存）。
依據：`CW.EXE.c`（Hex-Rays）、`CW.EXE` 二進位、`DAT/**/*.CMF` 全量掃描（67,600 條目）。

## 0. 資源分佈（UNC_HEADER 索引，67,600 筆）

| 副檔名 | 條目數 | 展開後總大小 | 格式 |
|---|---:|---:|---|
| `.PNG` | 23,802 | 970 MB | PNG（原樣或 zlib 包裝） |
| `.X` | 15,527 | 983 MB | 自訂容器 → DirectX `.x` binary/text（見 §1） |
| `.DDS` | 14,907 | 946 MB | DDS（`DDS \|` + u32 size） |
| `.OGG` | 11,966 | 204 MB | Ogg Vorbis |
| `.XMD` | 1,321 | 1,937 MB | 自訂動畫容器（見 §3） |
| `.TGA` | 48 | 76 MB | Targa |
| `.BMP` | 16 | 0 MB | BMP |
| `.PSD` | 6 | 2 MB | Photoshop PSD |
| 其他 | 7 | 0 MB | `.RO`/`.LOG`/無副檔名 |

DAT 分片條目的 `flag`：`1` = payload 是 plain zlib；`0` = payload 原樣存放，儲存長度是 `raw_size`（`comp_size` 只計內部酬載，不含標頭/加密包裝）。`tools/cmf.py: DatFile.blob()` 已據此回傳正確長度。

## 1. `.X` 網格容器

`.X` 有**三種**包裝，`tools/xmesh.py: unpack_any(blob)` 一次解完：

| 變體 | 判斷 | 內容 | 檔數 |
|---|---|---|---:|
| A. bzip 容器 | `blob[:16] == b"xof 0303bzip0032"` | 多段自訂 raw-deflate 區塊 → **二進位** DirectX token 串流 | 15,450 |
| P. 原樣 DirectX | `blob[:4] == b"xof "`（無壓縮外殼） | 文字 `xof 0303txt 0032`（72）或二進位 `xof 0303bin 0032`（3） | 75 |
| C. zlib 外殼 | `blob[:2] == b"x\x9c"`，解壓後是 txt / bzip / bin | zlib 外殼 + 上述（舊版誤判為「變體 B」，實測全在 plain/原樣分支；`unpack_any` 仍支援） | 0（本版無） |

### 1.1 變體 A：`xof 0303bzip0032` 容器（15,426 檔）

```
0x00  16 B   b"xof 0303bzip0032"        (取代 DirectX 的 "xof 0303bin 0032")
0x10  u32    total = 解壓後長度 + 16
0x14  區塊*  { u16 out_len, u16 in_len, "CK" (0x4B43), raw-deflate data[in_len-2] }
```

- 每個區塊是**獨立的 raw DEFLATE 流**（wbits = −15），輸出恰好 `out_len`（≤ 32768）位元組。
- **後續區塊可用前 32 KiB 的已輸出資料作為 preset dictionary**（`zdict = out[-32768:]`）。缺這個會出現 `invalid distance too far back`。
- 少數串流（~1%）最後一個 block 是**非標準 stored block：只有 2 位元 LEN、沒有 NLEN**，且有些少了結尾 block 標記（`zlib.eof == False`）或輸出少 1 位元組。`xmesh.py` 先試 zlib，失敗改用 `tools/xdeflate.py`（純 Python、含 bit-level block 追蹤、支援 no-NLEN stored block 與 preset window），並容許 `total-1`。
- 把區塊串接後的輸出就是變體 B/C 的「去掉 16 B 標頭」版本：直接是二進位 token 串流，開頭為 `1f 00 01 00 05 00 00 00 "Frame"`。

### 1.2 DirectX 二進位 token 串流（`tools/xparse.py`）

標準 DirectX `.x` 二進位格式（DirectX SDK `dxfile.h` token 值），差別只在檔頭 16 B：

| token | 值 | 酬載 |
|---|---:|---|
| NAME | 1 | u32 len + bytes |
| STRING | 2 | u32 len + bytes |
| INTEGER | 3 | i32 |
| GUID | 5 | 16 B |
| INTEGER_LIST | 6 | u32 count + i32[count] |
| FLOAT_LIST | 7 | u32 count + f32[count] |
| OBRACE/CBRACE | 10/11 | — |
| OBRACKET/CBRACKET | 14/15 | — |
| SEMICOLON/DOT/COMMA | 20/18/19 | — |
| TEMPLATE | 31 | `NAME` + `{...}` |
| WORD,DWORD,FLOAT,DOUBLE,CHAR,UCHAR,SHORT,USHORT,VOID,LONG,ULONG,UNICODE,ARRAY | 40..52 | 模板定義用 |

串流開頭是內嵌的 template 定義（`Frame`, `Matrix4x4`, `FrameTransformMatrix`, `Vector`, `MeshFace`, `Mesh`, `MeshNormals`, `Coords2d`, `MeshTextureCoords`, `ColorRGBA`, `Material`, `MeshMaterialList`, `TextureFilename`, `XSkinMeshHeader`, `SkinWeights`, `VertexDuplicationIndices`…），之後是資料物件樹。

物件命名慣例：`<MESH>_MC`（Mesh，含 `nVertices`/`vertices`/`nFaces`/`faces`）、`_NORMAL`（MeshNormals）、`_TEX_COORD_CH_1`（MeshTextureCoords）、`_MATERIAL`（MeshMaterialList，子節點 `Material` 與 `TextureFilename`）、`_SKIN_HEADER`（XSkinMeshHeader）、`_SKIN_WEIGHT`（SkinWeights，欄位 `BIP01_HEAD` 等骨名）。

**D3DX 會把同類純量合併成單一 `INTEGER_LIST`/`FLOAT_LIST`**，所以 `xparse.decode_body()` 先攤平，再依模板欄位順序位置化解碼：

- `Mesh`: `[nVertices, nFaces]`（i32）+ 攤平的 faces 串流；`FLOAT_LIST` = nVertices×3。
- `MeshNormals`: `[nNormals, nFaceNormals]` + face 串流；法線 nNormals×3。
- `MeshTextureCoords`: `[nTextureCoords]`；UV nTextureCoords×2。
- `MeshMaterialList`: `[nMaterials, nFaceIndexes]` + faceIndexes。
- `Material`: 11 floats = faceColor(4), power(1), specularColor(3), emissiveColor(3)。
- `FrameTransformMatrix`/`Matrix4x4`: 16 floats 矩陣。
- `TextureFilename`: 字串（如 `2ND_RARE_AVATAR_UP_LINE.dds`）。
- `SkinWeights`: 骨名 + `[nWeights]` + vertexIndices(n) + weights(n floats)。
- `XSkinMeshHeader`: 3 個 u16 → `[0,0,0]`（未蒙皮）。

`parse_x(raw)` 回傳 `{"format": "bin"|"txt", "templates": [...], "root": [obj, ...]}`；每個 obj = `{"type","name","data","children"}`。

### 1.3 全量驗證

全量掃描工具：`tools/sweep_x.py index [OUT] [--retry]`（`--retry` 只重跑上次失敗的列）。
逐檔索引：`docs/index/x_index.jsonl`（15,527 行，9.7 MB；每行 `{dat,name,kind,fmt,ok,meshes,verts,faces,nTextures,textures[],frames,animSets,skinned,types,error}`）。

| 統計 | 值 |
|---|---|
| `.X` 條目總數 | 15,527 |
| `bzip-binary` / `plain` 容器的條目 | 15,450 / 75（其中 plain txt 72、plain bin 3） |
| 解析成功 | **15,525 / 15,527** |
| 失敗（原始檔內容缺失，非解析器問題） | 2（`GUST_NPC_DUNGEON_MONSTER_BOSS_ULTIMATE.X`：第 6 個 chunk 少了 1 B，token 流在 204,337 偏移錯位；`300925305_..._LOWBODY.X`：token 流尾端被截，FLOAT_LIST 計數超出緩衝） |
| 解析出 `Mesh` 物件 | 34,591 |
| 頂點總數 | 28,499,495 |
| 面總數 | 24,681,450 |
| 含蒙皮（`XSkinMeshHeader`/`SkinWeights`）的檔案 | 5,540 |
| 引用貼圖的檔案 / 貼圖引用總數 | 14,241 / 67,936 |
| 無 Mesh 的檔案（純 Frame/相機/燈光） | 81 |
| 最大網格 | `WI_DUNGEON_SERVICEAREA1_STAGE2.X`：265,910 頂點 / 198,244 面 |

解析樹格式（`parse_x`）：每個 DataObject 是 `{type, name, data, children}`；`root` 是 DataObject 的 list。
例：`2ND_RARE_AVATAR_UP_LINE.X` → `root[0]` = `Frame "SCENE_ROOT"` → 子 `Frame`（`FrameTransformMatrix` + `Mesh`），
`Mesh.data` = `{nVertices, vertices[[x,y,z]...], nFaces, faces[[i,j,k]...]}`。

### 1.4 已知 salvage 個案

3 個 bzip 檔的最後一個 deflate block 少了結尾標記（`eof=False`），輸出仍比宣告少 1 B；`xmesh.unpack_bzip()` 容許 `out_len-1`/`total-1`。其中 1 個（`300404407_..._HAND.X`）完整可解析；另外 2 個檔案尾端 token 被切斷，`xparse` 會拋 `XParseError`，可用 `xmesh.unpack_any()` 手動取回部分 token。

## 2. `.X` 與 `.XMD` 的配對

`CNKDXDeviceXMesh::SaveOptimizedManualAnim`（~`0x11E2A80` 區塊）用 `sub_42D890(lpFileName, L".X", …)` 與 `sub_4303F0(..., L".XMD", 4, L"_NEW.X", 6)` 產生檔名，所以動畫檔就是 `<mesh>.XMD` 與 `<mesh>_NEW.X`；`sub_11D5960` 負責輸出。`.X` 的 `CNKDXDeviceXMesh::LoadD3DXSkinnedMesh`（`sub_11E08E0`）以 `D3DXLoadMeshHierarchyFromXInMemory` 讀 mesh，`.XMD` 由 `CNKDXDeviceXMD` 讀（見 §3）。

## 3. `.XMD` 動畫容器（`tools/xmd.py`）

兩種檔頭：

| 變體 | 檔頭 | 檔案數 | 每個 key 的內容 |
|---|---|---:|---|
| modern | `0x91` + varint-length ASCII `"CLOSERS_XMD_0001\0"` + u32 ×2（seen `8`, `1`） | 1,010 | `u32 time` + `v40`（40-B 記錄串流）+ `v28`（28-B 記錄串流） |
| legacy | `u32 tag`（例：`6`、`4`、`0x45`、`0x245`…）+ 直接接 stream | 310 | `u32 time` + `v40`（無 v28 串流） |
| `.x` 格式 | 檔頭 `xof ` 或二進位 token | 1 | 交由 `xparse` 處理 |

stream 內容（`sub_13A6670`/`sub_13A5470`/`sub_13A59C0`/`sub_13A5830` 反推）：

```
varint  nset
repeat nset:
  wstring  name_a           (varint byte_len + UTF-16LE；例如 "USN_ASTAND")
  wstring  name_b
  f32      value            (例如 2.1 / 20.0)
  u8       flag             (0/1)
  vec40    v40              (varint n + n × 40 B)
  varint   nkeys
  repeat nkeys:
    u32     time            (f32 位元，秒；0.0333 = 1/30 秒)
    v40     40-B 記錄串流    (varint n + n × 40 B；每筆 10 float)
    v28     28-B 記錄串流    (現代格式；每筆 7 float，含 quaternion xyz w 與位置)
```

**varint 編碼與 LEB128 相反**：低位元組在前，7 bits/byte，但**最後一個 byte 的 bit7 設為 1**（`while not (c & 0x80)` 繼續）。解碼器在 `tools/xmd.py: Reader.varint()`，上限 5 bytes。

40 B 記錄（10 float）與 28 B 記錄（7 float）為固定大小原樣資料，`xmd.py` 原樣輸出 float 陣列，未再解讀語義。

### 全量驗證

| 統計 | 值 |
|---|---|
| `.XMD` 條目 | 1,321（1,010 modern + 310 legacy + 1 `.x`） |
| 解析成功（消耗完所有位元組） | 1,321 / 1,321 |
| 動畫集 | 15,455 |
| keyframe 數 | 664,711 |
| 40-B 記錄總數 | 21,691,673 |

## 4. 貼圖與音訊

| 格式 | 包裝 | 說明 |
|---|---|---|
| `.DDS` | 多為 `flag=1` zlib；解壓後 `b"DDS \|"` + `u32 124`（標準 DDS_HEADER，格式 `DXT5`/`DXT1` 等） | `DDS_HEADER` 位於 offset 4（含 size 欄 124 = `0x7c`），與標準 DDS 相同；只是 magic 是 `DDS \|` 而非 `DDS ` |
| `.PNG` | `flag=0` 原樣（與所見一致）或 zlib 包裝 | |
| `.OGG` | zlib 包裝；解壓後 `OggS` | Ogg Vorbis 音效/音樂 |
| `.TGA` | zlib 包裝；解壓後標準 TGA header | |
| `.BMP` | zlib 包裝；解壓後 `BM` | |
| `.PSD` | zlib 包裝；解壓後 `8BPS` | |

`DatFile.read(entry)` 對上述所有 `flag=1` 條目直接 zlib 解壓即可；`flag=0` 條目回傳原樣資料。

## 5. 工具

- `tools/xdeflate.py` — 純 Python raw-DEFLATE（bit-level block 追蹤；支援 preset window、no-NLEN stored block）。
- `tools/xmesh.py` — `.X` 三種變體解包（`unpack_any`、`unpack_bzip`、`pack_binary`）；CLI `python3 tools/xmesh.py file.X out.bin`。
- `tools/xparse.py` — 二進位/文字 DirectX token 串流 → 場景樹 dict；CLI `python3 tools/xparse.py out.bin`。
- `tools/xmd.py` — `.XMD` modern/legacy 解析；CLI `python3 tools/xmd.py file.XMD`。
