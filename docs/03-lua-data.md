# 03 — LUA 資料表（`DAT/SCRIPT_PACK.CMF`）

狀態：**全部 7,972 個 `.LUA` 已成功以 VM 執行並匯出（0 失敗）**（2026-12-19）。
依據：`tools/lua51.py`（chunk 剖析）、`tools/lua_data.py`（Lua 5.1 data VM）、`tools/dump_lua_data.py`（全量掃描/匯出）、`tools/cmf.py`。

## 1. 執行方式

`DAT/SCRIPT_PACK.CMF` 的 7,972 個 `.LUA` 條目全都是 Lua 5.1 chunk，內容是**純資料宣告**
（`NEWTABLE / SETTABLE / SETLIST / LOADK`，沒有函式呼叫或迴圈；`ABANDONED_STATION_STAGE1_PLANMAP.LUA`
6,159 條指令中 96% 是這四種 opcode，沒有 `CLOSURE/CALL`）。因此不需要通用 Lua 解譯器，
只需執行 top-level chunk 後把全域表轉成 JSON：

```python
import cmf, lua_data
d = cmf.parse_dat('DAT/SCRIPT_PACK.CMF')
e = next(x for x in d.entries if x.name == 'STRING_TABLE_USA.LUA')
data = lua_data.chunk_to_data(d.read(e), max_steps=300_000_000)
```

- 每個 chunk 回傳 `{top_level_name: value}`（例如 `{'ITEM_TEMPLET': [...]}`）。
- 空表 `{}` 以 `{}` 匯出（Lua 的 `m_vecPosBefore = {}` 等）。
- 陣列部分（key 1..n 且無洞）匯出成 JSON list；混合 key 匯出成 dict（key 字串化）。
- 以 table 當 key 的罕見情況以 `"<table:ID>"` 字串化（Lua 依 identity 比較，此類只在少數檔出現）。

### VM 需要注意的語意（已修於 `tools/lua_data.py`）

| 項目 | 規則 |
|---|---|
| 數字字串參與算術 | `_tonum()` 把 bytes/None 轉成數字（Lua 自動強制轉型） |
| `UNM` | `-_tonum(x)` |
| `SETLIST` | `C == 0` 時，**下一條原始指令**是 `(count \| base<<23)`（Lua 5.1 `luaK_setlist` 的 C=9-bit count / B=9-bit base；base 0 → 1）；`B == 0` 時 count 取到 stack top。先前把 `B==0` 當變體的實作是錯的（已移除）。 |
| table 作 key | `('@table', id(k))`，輸出時轉 `"<table:...>"` |
| 上限 | `max_steps=300_000_000`（`ITEM_TEMPLET3.LUA` 需要 400 萬+ 步，17.5 s） |

## 2. 全量結果

| 指標 | 值 |
|---|---:|
| `.LUA` 條目 | 7,972 |
| 原始大小合計 | 342 MB |
| 轉換成功 / 失敗 | **7,972 / 0** |
| 掃描耗時 | 190.5 s |
| 匯出（JSON.gz） | `build/lua_dump/<NAME>.LUA.json.gz`，7,972 檔，51 MB，225.5 s |

重現：
```
python3 -u tools/dump_lua_data.py stats
python3 -u tools/dump_lua_data.py dump build/lua_dump [NAME-GLOB]
```

`build/` 已列入 `.gitignore`（產物不進 git）。較大的檔：

| 檔 | json.gz |
|---|---:|
| `ITEM_TEMPLET3.LUA` | 867 KB |
| `STRING_TABLE_QUEST9_USA.LUA` | 762 KB |
| `STRING_TABLE_QUEST8_USA.LUA` | 634 KB |
| `STRING_TABLE_USA.LUA` | 619 KB |
| `CHAT_MANAGER_CHN.LUA` | 591 KB |

## 3. 頂層全域變數（2836 個不同名稱）

| 全域名 | 出現檔數 | 內容 |
|---|---:|---|
| `BASE_TEMPLATE` | 5,198 | 單位/怪物基礎模板（`GUST_*` 檔） |
| `GAME_UNIT_TEMPLET` | 4,589 | 單位模板 |
| `PHYSIC_PARAM` | 3,486 | 物理參數 |
| `DungeonData` | 814 | 副本資料（`DI_*`） |
| `DIALOG` | 673 | 對話（`DLG_*`） |
| `WORLD_TEMPLET` | 425 | 世界/場景（`WI_*`） |
| `m_PlanMapData` | 354 | 關卡平面/碰撞/檢查點（見 `docs/04-planmap.md`） |
| `m_mapUnitUserStat` | 107 | 角色數值（`GUST_USER_*_STAT`） |
| `RespawnPackage` | 48 | 重生點（`RESPAWN_*`） |
| `PARTICLE_SYSTEM` | 36 | 粒子系統 |
| `m_mapDamageEffectData` | 31 | 傷害特效 |
| `X_MESH_PLAYER` | 24 | 角色 mesh 表 |
| `DAMAGE_DATA` | 23 | 傷害表 |
| `STRING_TABLE` | 21 | 字串表（見 §4） |
| `TownData` | 20 | 城鎮（`TI_*`） |
| `QUEST_TEMPLET_TALK_SCPIRT` | 19 | 任務對話腳本 |
| `SKILL_TEMPLET` | 14 | 技能表 |
| `DAMAGE_FACTOR_DATA` | 9 | 傷害係數 |
| `nationalCode` 等 | 7 | `CHAT_MANAGER*.LUA` 的扁平設定 |

其餘為多檔重複出現的扁平設定鍵（`CHAT_MANAGER` 系列各 40+ 個 key）。

### 檔名分群

| 前綴/樣式 | 檔數 | 說明 |
|---|---:|---|
| `GUST_*` | 5,306 | 單位/怪物/APC/avatar/裝備 模板（`BASE_TEMPLATE` + `GAME_UNIT_TEMPLET` + `PHYSIC_PARAM`） |
| `DI_*` | 1,127 | 副本副本定義（`DungeonData` 或 `m_PlanMapData`） |
| `DLG_*` | 673 | 對話（`DIALOG`） |
| `WI_*` | 463 | 世界場景（`WORLD_TEMPLET` 或 `m_PlanMapData`） |
| `*_TEMPLET*` | ~117 | 各種資料表（`ITEM_TEMPLET*`、`SKILL_TEMPLET`、`DAMAGE_TEMPLET`…） |
| `STRING_TABLE*` | 22 | 字串表 |
| `DAMAGE*` | 66 | 傷害資料 |
| `PARTICLE_SYSTEM*` | 36 | 粒子 |
| `RESPAWN_*` | 49 | 重生點 |
| `TI_*` | 20 | 城鎮 |
| `X_MESH_PLAYER*` | 24 | 角色 mesh |
| `XET_TABLE*`/`XMD_TABLE` | 6 | 資源對照表 |
| 其他 | ~150 | `EXP_TABLE`、`CWENUM`、`ITEM_OPTION`、`FILE_TABLE_*` 等 |

## 4. 主要資料形狀（樣本）

### `STRING_TABLE`（`STRING_TABLE_USA.LUA` 等）

`STRING_TABLE` = list，每項 `[id, key, text]`：

```json
[0, "INVAILD_STRING", "INVAILD_STRING"]
[1, "BLANK", ""]
[2, "MYUNITNAME", "Display My Name"]
```

`STRING_TABLE_USA.LUA` 有 33,379 項。分檔：`STRING_TABLE_USA / _ITEM / _ITEM2 / _QUEST / _QUEST3..11 / _QUEST_ETC / _CHAR`。
`CHAT_MANAGER_*.LUA` 是 36 個 top-level 設定的扁平表 + `m_mapChatColor`（17 項）。

### `ITEM_TEMPLET`（`ITEM_TEMPLET[1..4].LUA`）

`ITEM_TEMPLET` = list，每項一個道具/時裝模板：

```json
{"m_ContentVersionNum": "CVN_STRIKER_UNIT_SELECT", "m_ItemID": 300000101,
 "m_pName": "ST_ITEM_300000101", "m_SetName": "BASIC",
 "m_IconName": "HQ_300000101_GUST_USER_STRIKER_BASIC.PNG",
 "m_pDesc": "BLANK", "m_ItemType": "IT_AVATAR", "m_ItemGrade": "IG_NORMAL",
 "m_UnitType": "GUST_USER_STRIKER", "m_Level": 1,
 "m_EquipPos": "EP_AVATAR_WEAPON", "m_ItemSubType": "IST_INVALID",
 "m_GoldBuy": 100, "m_GoldSell": 10, "m_bQuantity": 0, "m_QuantityMax": 1,
 "m_BoundType": "IBT_INVALID", "m_RequireSealItemCount": 0,
 "m_BoundMax": 0, "m_bStartBound": 0, "m_UniqueEquipID": 0, ...}
```

四個檔案的 `ITEM_TEMPLET` 項目數：`ITEM_TEMPLET.LUA` 13,718（另有 `SEAL_ITEM_ID`、
`SINGLE_TUNING_LIMIT`、`m_mapAuctionSellTimeFee` 等頂層鍵）、`ITEM_TEMPLET2.LUA` 8,044、
`ITEM_TEMPLET3.LUA` 27,521、`ITEM_TEMPLET4.LUA` 3,849（合計 53,132）。`ITEM_TEMPLET3.LUA`
原始 35.4 MB、`ITEM_TEMPLET.LUA` 15.7 MB，需要 `max_steps` ≥ 300M 才能跑完。

### `m_PlanMapData`

見 `docs/04-planmap.md`：354 檔、2,640 碰撞面、2,726 檢查點。

### `DIALOG` / `DungeonData` / `WORLD_TEMPLET` / `GUST_*`

- `DIALOG`：673 個 `DLG_*` 檔；一檔一個 `DIALOG` 表。
- `DungeonData`：`DI_*` 副本（814 檔）。
- `WORLD_TEMPLET`：`WI_*` 世界場景（425 檔）。
- `GUST_*`：每檔 `BASE_TEMPLATE`、`GAME_UNIT_TEMPLET`、`PHYSIC_PARAM`（有時加上 `m_mapUnitUserStat`）。

（詳細欄位可直接讀 `build/lua_dump/<NAME>.json.gz`；本文件只列穩定結構與示例。）

## 5. 已知限制

- VM 只支援資料 chunk：`CALL`（非 callable 的執行期函式）、`CLOSURE`、`TAILCALL` 會拋 `VMError`
  （全量掃描未觸發，代表 7,972 個 `.LUA` 皆無此類 opcode）。
- `TFORLOOP` 為 stub、`GETUPVAL/SETUPVAL` 略過（未使用）。
- `lua_data.py` 回傳的 float 若為整數值會正規化為 int；非整數維持 float（JSON 精度約 6 位有效數字，
  原始 Lua 為 float32 常數）。
