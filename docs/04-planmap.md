# 04 — 關卡平面圖（`m_PlanMapData`）

狀態：**已由 Lua 資料 VM 匯出全部 354 檔**（2026-12-19）。
依據：`DAT/SCRIPT_PACK.CMF` 內的 `*_PLANMAP.LUA` / `*_PLAN_MAP.LUA`；載入函式 `CW.EXE` `sub_10F4500`。
範例：`ABANDONED_STATION_STAGE1_PLANMAP.LUA`（raw 56,252 B，6,159 指令，全部是資料建表）、
`ABANDONED_STATION_STAGE2_PLANMAP.LUA`。
匯出檔：`build/lua_dump/<NAME>.LUA.json.gz`（`ABANDONED_STATION_STAGE1_PLANMAP.LUA` 解壓後約 45 KB JSON）。

## 1. 分佈

以 `m_PlanMapData` 為唯一（或主要）top-level 全域的檔共 **354** 個：

| 前綴 | 檔數 | 用途 |
|---|---:|---|
| `DI_*` | 313 | 副本關卡 |
| `WI_*` | 38 | 世界場景 |
| `ABANDONED_STATION_STAGE*_PLANMAP` | 2 | 獨立命名 |
| `PM_DI_ESCAPE_SUBWAY_STAGE1_PLAN_MAP` | 1 | |

合計 **2,640** 個碰撞面（`m_mapCollisionPlane`）、**2,726** 個檢查點（`m_mapCheckPoint`）、
約 86,488 個頂點、95,158 個三角形。每檔至少 1 個碰撞面。

## 2. 結構（`m_PlanMapData`）

```
m_PlanMapData = {
  m_vecStartingPosBlue = { }     -- 354 檔皆為空表（未用；起始點改由檢查點/重生表給）
  m_vecStartingPosRed  = { }
  m_vecRespawnPoint    = { }
  m_mapCheckPoint      = [ { … } ]      -- 2,726 筆
  m_mapCollisionPlane  = [ { … } ]      -- 2,640 筆
  m_mapRoute           = [ { … } ]      -- 選用，僅 9 檔（例：DI_GANGNAM_DEFENCE_STAGE1_PLAN_MAP）
}
```

### 2.1 `m_mapCheckPoint[]`

用於副本關卡的路徑/相機/刷怪檢查點。**方向是有向圖**：`Before/Next` 各是陣列（一元或空表占位），
座標為世界空間 `[x, y, z]`（Z-up 觀察：地面 y 為常數接近 0）。

| 欄位 | 型別 | 說明 |
|---|---|---|
| `m_CPID` | int | 檢查點 ID（`10000`、`20000`、`40000` 系列分段；少數「before-only」節點無此欄） |
| `m_Pos` | `[x,y,z]` | 本節點座標（2,699/2,726 有；其餘僅有 before 資料） |
| `m_vecCPIDBefore` / `m_vecCPIDNext` | `[int]` 或 `{}` | 前後相鄰 CP ID（起點 before 為 `{}`，終點 next 為 `{}`） |
| `m_vecPosBefore` / `m_vecPosNext` | `[{m_vecPos*: [x,y,z]}]` | 前/後節點座標（單元素包裝） |
| `m_vecDirVecBefore` / `m_vecDirVecNext` | `[{m_vecDirVec*: [x,y,z]}]` | 前/後方向單位向量 |
| `m_vecDirDegreeBefore` / `m_vecDirDegreeNext` | `[{m_vecDirDegree*: [x,y,z]}]` | 前/後角度（度）；出現 `[{}]` 表示無 |

範例（`DI_AIRPORT_INNER1_STAGE1_PLAN_MAP.LUA` CP0→CP1）：

```json
{"m_CPID": 20000, "m_vecCPIDBefore": {}, "m_vecCPIDNext": [20001],
 "m_Pos": [-4528.64, 0, -7146.36],
 "m_vecPosBefore": {}, "m_vecDirVecBefore": {}, "m_vecDirDegreeBefore": {},
 "m_vecPosNext": [{"m_vecPosNext": [-2330.43, 0, -7146.36]}],
 "m_vecDirVecNext": [{"m_vecDirVecNext": [1, 0, -2.22127e-07]}],
 "m_vecDirDegreeNext": [{"m_vecDirDegreeNext": [0, 1.27269e-05, 0]}]}
```

`ABANDONED_STATION_STAGE1_PLANMAP.LUA` 的 CP0 為 `m_CPID=10000`，`m_vecCPIDNext=[10001]`，
`m_vecPosNext=[{"m_vecPosNext": [4471.35, 0, 0]}]`（該檔無 `m_Pos`，同 2,699/2,726 的規則）。
弧長以 Coords/角度皆對齊：`m_vecDirVec*` 為單位向量、`m_vecDirDegree*` 為角度制。

### 2.2 `m_mapCollisionPlane[]`（可行走平面/碰撞幾何）

每個平面是一組帶屬性的平面多邊形（通常是凸多邊形）網格：

| 欄位 | 型別 | 說明 |
|---|---|---|
| `m_Name` | str | 例：`PM_DI_ABANDONED_STATION_STAGE1_SUB1_MAIN` |
| `m_StageID` | str | 所屬子關卡，例：`DI_ABANDONED_STATION_STAGE1_SUB1`（一檔多 SUB） |
| `BlockData` | dict | `{m_dwBlockCount, m_fWidth, m_fHeight, m_fXBlockSize, m_fZBlockSize}` — 空間分割/查詢格 |
| `MeshBoundingRect` | dict | `{m_Left, m_Right, m_Top, m_Bottom}` 各 `[x,y,z]` 四角 |
| `Variables` | dict | `{m_fGravity, m_fSlippery, m_fDirection, m_fDotDamage, m_fEvent}`（141/2,640 有非空值；其餘 `{}` 代表 0） |
| `VertexList` | dict | `{VertexCount: N, "1": {m_Vertex: [x,y,z]}, …, "N": {...}}` — **1-based** |
| `TriangleList` | dict | `{TriangleCount: N, "1": {m_Id1, m_Id2, m_Id3}, …}` — **索引語意見下** |

Triangle 索引（**已全量驗證**：92,518 個三角形、0 個越界）：

```json
"TriangleList": {"TriangleCount": 2,
                 "1": {"m_Id2": 2, "m_Id3": 1},
                 "2": {"m_Id1": 2, "m_Id3": 3}}
```

- `m_Id1 / m_Id2 / m_Id3` 是 **0-based 頂點索引**（對應 `VertexList` 的鍵 `1..N` → 索引 `0..N-1`）。
- **缺欄位 = 0**（Lua 建表時省略預設值 0）：`m_Id1` 缺 → `0`，`m_Id2` 缺 → `0`，`m_Id3` 缺 → `0`。
  全量 92,518 tri 的欄位組合：
  - 全部三欄都有：86,964
  - `m_Id1` 缺（=0）：2,348
  - `m_Id3` 缺（=0）：1,712
  - `m_Id2` 缺（=0）：1,494
- 驗證結果：最大索引都 `<= VertexCount-1`（0 越界）、沒有重複頂點索引的退化三角形、
  276 個 zero-area 共線三角形（0.3%）、法線朝上 88,462 / 朝下 252 / 水平退化 276。
- `VertexList` 與 `TriangleList` 的 `*Count` 與實際項目數 **2,640/2,640 一致**（0 不符）。

範例（`ABANDONED_STATION_STAGE1_SUB1_END`，4 頂點 2 三角形）：

```json
"VertexList": {"VertexCount": 4,
  "1": {"m_Vertex": [4285.82, 5, -235]}, "2": {"m_Vertex": [4474.96, 5, -235]},
  "3": {"m_Vertex": [4474.96, 5, 235]}, "4": {"m_Vertex": [4285.82, 5, 235]}},
"TriangleList": {"TriangleCount": 2,
  "1": {"m_Id2": 2, "m_Id3": 1},          // => (0, 2, 1)
  "2": {"m_Id1": 2, "m_Id3": 3}}          // => (2, 0, 3)
```

- 995/2,640 個平面有 y 方向落差 > 1（斜坡/樓梯，因此不是每個平面都是水平面；
  三角形取向以法線朝上為主）。
- `MeshBoundingRect` 的 `m_Left/m_Right/m_Top/m_Bottom` 給 4 個 XZ 角的 3D 座標。
- `BlockData.m_dwBlockCount` 通常 = 1；`m_fXBlockSize * m_dwBlockCount = m_fWidth`、`m_fZBlockSize = m_fHeight`。

### 2.3 `m_mapRoute[]`（選用，9 檔）

自動行走/怪物路徑折線：

```json
{"m_Name": "ROUTE_RIGHT_TOP",
 "m_vecPos": [[31546, 0, -6427], [30823, 0, -6347], [29834, 0, -6418],
              [29063, 0, -6742], [28207, 0, -6865], [27272, 0, -7200], [26795, 10, -7242]]}
```

（`DI_GANGNAM_DEFENCE_STAGE1_PLAN_MAP.LUA`；還有 `ROUTE_RIGHT_BOT`、`ROUTE_LEFT_TOP/BOT`、`*_UP` 等支線。）

## 3. 串接注意事項

- 同一檔的多個 `m_StageID`（`SUB1/2/3/4`）以 `_START / _MAIN / _END` 命名，對應檢查點走廊的起訖
  平面；`_END` 通常是單一四邊形（4 頂點）的出口。
- `m_Name` 前綴 `PM_` = plan map。
- 座標單位：與 `.X` mesh 及 `m_Pos` 同為世界單位（約 cm 級；SA 觀察地圖寬 ~數萬）。
- 整個 `m_PlanMapData` 表示“不可穿透的可行走區域”（碰撞平面）加“路線/相機節點”（check point），
  並非完整場景 mesh（場景 mesh 在 `WI_*` 的 `.X` 檔）。

## 4. 數值細節

- 3D 座標皆為 Lua float32 常數，JSON 匯出為 ~6 位有效數字（如 `-2.22127e-07`）。
- 空表 `{}` 在 Lua 原文中是 `{}`，不是缺欄位；`m_vecCPIDNext = {}` 表示終點。
- `m_vecPosBefore/Next` 及 `m_vecDir*` 都是**包一層 table 的陣列**（元素仍叫同名 key），
  非直接 `[x,y,z]`，解析時需取 `item["m_vecPosNext"]` 等。

## 5. 檢視器 / API

- `web/src/shared/planmap.ts`：`parsePlanMap(luaData)` 把 `m_PlanMapData` 轉成
  幾何陣列（`planes[].vertices/triangles`、`checkpoints[].pos/nextPos/nextIds`、
  `routes[].points`、`stats.min/max/stages`）。忠實對應本文件的規則：`VertexList`
  為 1-based dict、`TriangleList` 為 0-based 且缺欄位 = 0、`m_vecPosNext` 等為
  包一層 table 的陣列、`m_CPID` 可能缺席。
- 伺服器 `GET /api/planmap?name=<*_PLANMAP.LUA>`：以 Lua VM 執行該檔（`chunkToData`）
  後回傳 `{ name, planmap }`；非 planmap 檔或不存在回 404 `{ error }`。
- 檢視器點選 `*_PLANMAP.LUA` 直接以 three.js 畫出：碰撞平面（依 `m_StageID` 上色、
  半透明雙面 + 邊線疊層）、檢查點球體與 `Next` 連線（橘色）、`m_mapRoute` 折線（青色），
  並自動對焦到 `stats.min/max`。右側面板列出各 stage / plane / 檢查點 / route 摘要。
- 測試：`web/test/planmap.test.ts`（3 個案例，`ABANDONED_STATION_STAGE1_PLANMAP.LUA`
  的 12 平面 / 7 檢查點 / 4 stage、索引界內檢查，`DI_GANGNAM_DEFENCE_STAGE1_PLAN_MAP.LUA`
  的 route 折線，以及錯誤處理）。
