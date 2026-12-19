# 06 — 世界場景（`WORLD_TEMPLET`）

狀態：**425 個 `WI_*` 世界模板已可由 Lua VM 匯出並在檢視器中組裝**。
依據：`DAT/SCRIPT_PACK.CMF` 內 463 個 `WI_*.LUA`（其中 425 個含 `WORLD_TEMPLET`，38 個是
`m_PlanMapData` 平面圖，見 `docs/04-planmap.md`）；匯出檔 `build/lua_dump/<NAME>.LUA.json.gz`。
相關：`web/src/shared/world.ts`、`web/src/server/index.ts: worldFor()`、`GET /api/world?name=`。

## 1. `WORLD_TEMPLET` 結構

| 欄位 | 型別 | 說明 |
|---|---|---|
| `m_WorldID` | str | 例 `WI_DUNGEON_AIRPORT_INNER1_STAGE1` |
| `m_WorldName` | str | 顯示名稱（部分檔為非 ASCII 位元組，VM 匯出可能出現 U+FFFD） |
| `m_BGMName` | str | 背景音樂（例 `CM_DUNGEON_BGM1.MP3`） |
| `m_PlanMap` | str | 平面圖 `.lua` 檔名（小寫副檔名，例 `DI_AIRPORT_INNER1_STAGE1_PLAN_MAP.lua`） |
| `m_PlanMapData` | list | 平面圖 **mesh** 清單（`m_MeshName`、`m_Matrix`；例 `DI_AIRPORT_INNER1_STAGE1_PLAN_MAP.X`） |
| `m_TestMapStartingPos` | `[x,y,z]` | 測試起始點 |
| `m_FogData` | dict | `m_Color_255[4]`、`m_bEnable`、`m_fStartX/EndX/StartY/EndY` |
| `m_LightData` | dict | `m_fDepthMax`、`m_fHDRPower`、`m_fHDRBright`、`m_LightParamWorld{ m_LightType, m_LightPos, m_AmbientColor, m_SpecularColor, … }`、`m_LightParamUnit{…}` |
| `m_vecLensFlarePos` | list | `{ m_Name, m_LightPos }` |
| `m_SkyData` | dict | `{ m_bViewTrace, m_vecDomeData[] }`：天空球/雲層 mesh（`m_DomeMeshName`、`m_Matrix`、`m_AddMatrix`、`m_RotateSpeed`） |
| `m_vecWorldObjData` | list | 放置的場景物件（下表） |
| `m_vecEventWorldCamera`、`m_vecEventCameraOffset`、`m_MiniMapData` | dict | 大多為空 |
| `m_vecWorldScreenEffect` | list | `{ m_TexName }`（畫面特效貼圖） |

### 1.1 `m_vecWorldObjData[]`

425 個世界中合計 **23,290** 個物件（中位數 47，最大 379；2 個世界 0 物件、14 個 <10）。
物件可用的欄位（全量統計）：

| 欄位 | 出現次數 | 說明 |
|---|---:|---|
| `m_PriorityType`、`m_MeshName`、`m_bDOF`、`m_LightType`、`m_Matrix` | 23,290 | 每筆都有 |
| `m_LightMapName`、`m_ShadowMapName` | 各 42 類（多數世界） | 光照/陰影貼圖（DDS） |
| `m_bAlphaObject` | — | 透明物件旗標 |
| `m_bUseObjectLight`、`m_LightColor[4]` | — | 物件自帶光照顏色（例 `[0.5,0.5,0.5,1]`） |
| `m_Layer` | — | 渲染層（`ROL_MAP_1..9`、`ROL_SKY_*`…） |
| `m_TexChangeXETName` | — | 換貼圖 `.xet`（見 §3） |
| `m_CameraHide`、`m_fMipMapBias`、`m_bReflect`、`m_fReflectOffsetFactor`、`m_bMainParticle` | — | 其他旗標 |

`m_Matrix` 為**相對位移/旋轉/縮放**的稀疏表，欄位可缺（缺 = 預設）：

| 鍵 | 出現次數 | 意義 |
|---|---:|---|
| `Move` | 10,324 | `[x,y,z]` 平移（世界單位） |
| `Scale` | 4,429 | `[sx,sy,sz]`（常見 `[1,-1,1]`、`[-1,1,1]` 為鏡像） |
| `RotateDegree` | 3,840 | `[rx,ry,rz]` 角度（度） |
| `m_BillBoardType` | 742 | `BBT_ALL` / `BBT_Y` / `BBT_Z` / `BBT_X`（粒子/公告板） |

`m_SkyData.m_vecDomeData[]` 同樣使用 `m_Matrix`（1,936 個 Move、890 個 Scale、300 個 RotateDegree），
並有 `m_AddMatrix`（例 `{"RotateDegree":[0,0,15]}`，供 `m_RotateSpeed` 旋轉動畫的附加矩陣）。

檢視器的組裝順序（`web/src/client/main.ts: worldMatrix()`）：
`world = T(Move) · Rz(rz) · Ry(ry) · Rx(rx) · S(Scale)`（D3DX 左手座標、列向量慣例）。

### 1.2 範例（`WI_DUNGEON_AIRPORT_INNER1_STAGE1.LUA`）

70 個物件 + 7 個天空穹頂，全部 mesh 皆存在於 DAT：

```json
{"m_PriorityType":"PT_HIGH","m_MeshName":"AIRPORT_INNER1_STAGE1_Wall01.X",
 "m_LightMapName":"AIRPORT_INNER1_STAGE1_Wall01_LightingMap.dds",
 "m_LightType":3,"m_Matrix":{}}
{"m_PriorityType":"PT_MIDIUM","m_MeshName":"WI_DUNGEON_AIRPORT_LEMSKEEPER1.X",
 "m_Layer":"ROL_SKY_9","m_LightColor":[-10,-5,-1,1],
 "m_Matrix":{"Move":[40000,-7000,10000],"RotateDegree":[0,90,0]}}
```

天空：`m_vecDomeData[0] = { m_DomeMeshName: "Dungeon_Rooftop_Sky.x", m_Matrix: { Move: [0,-10000,0] }, m_AddMatrix: {} }`。

## 2. 全量統計（425 個世界）

| 指標 | 值 |
|---|---:|
| 含 `WORLD_TEMPLET` 的 `WI_*.LUA` | 425（另 38 個是 `*_PLAN_MAP` 的 `m_PlanMapData`） |
| `m_vecWorldObjData` 總數 | 23,290 |
| 物件 `m_MeshName` 不在 DAT 索引者 | 1,192（多為舊版/已移除場景 mesh，例 `WI_CAMP_MYROOM_TEST.X`） |
| `m_PlanMap` 指向的 `.LUA` 存在 | 0/417（字串為小寫 `.lua`，索引為大寫 `.LUA`；`worldFor()` 以大小寫不敏感比對後可解析） |
| `m_PlanMapData[].m_MeshName` 存在 | 400/417（其餘為舊命名） |
| 最大世界 | `WI_DUNGEON_FOREST_DEMI3_STAGE1`：379 物件 |

> 注意：`WORLD_TEMPLET` 只出現在 `WI_*` 檔；`DI_*` 檔是 `DungeonData`（副本難度 → Stage → SubStage
> → `m_WorldID` / `m_PlanMap`）與 `m_PlanMapData`（見 `docs/03-lua-data.md`、`docs/04-planmap.md`）。
> `DungeonData.m_mapStage[].m_WorldID` 即此處的 `m_WorldID`，可從副本頁面跳到世界。

## 3. 換貼圖（`m_TexChangeXETName`）

物件可帶 `m_TexChangeXETName`（例 `ABANDONED_STATION2_STAGE1_Tree.xet`），對應 `XET_TABLE.LUA`
（2,797 筆）的 `m_DeviceID`：每筆 `m_mapTexChange[] = { m_OrgTexName, m_ChangeTexName }`，把原貼圖
換成另一套（多為 `ALPHA_A → ALPHA_B` 時裝變體）。`XET` 檔本身不在 DAT 索引中（0 個 `.xet` 條目），
故檢視器目前只顯示名稱、不套用置換。

## 4. 檢視器

點選 `WI_*.LUA`（含 `WORLD_TEMPLET`）時：

1. 以 `/api/asset` 抓取每個放置物件的 mesh（每批 8 個平行），用 `worldMatrix()` 的 T·R·S
   放進 `object:<mesh>` 子群組；缺檔的物件計入 `failed` 但不中斷。
2. 若有 `m_PlanMap`（解析大小寫後存在），再載入 `/api/planmap` 並以 `buildPlanMapGroup()`
   把碰撞平面/檢查點/路線疊在同一世界下（與 `docs/04-planmap.md` §5 相同的幾何）。
3. 相機自動對焦整個 `contentRoot`；資訊列顯示物件數/天空數/已載入數/頂點數/BGM。
4. 右側面板列出 `WORLD_TEMPLET` 摘要（BGM、planmap、fog、light、layer 清單、前 200 個放置物件）。

## 5. 測試與 API

- `GET /api/world?name=<WI_*.LUA>` → `{ name, world: { id, name, bgm, planMapLua,
  planMapLuaResolved, planMapMeshes, startingPos, fog, light, placements[], stats } }`；
  非世界檔回 404 `{ error: 'no WORLD_TEMPLET in …' }`。
- `web/test/world.test.ts`（3 個案例）：`WI_DUNGEON_AIRPORT_INNER1_STAGE1.LUA`
  （70 物件 + 7 天空、`m_PlanMap` 解析、`ROL_SKY_9` 旋轉物件、start/fog/light）、
  錯誤處理、`exists()` 過濾缺失 mesh。
