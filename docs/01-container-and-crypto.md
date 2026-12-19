# 01 — CMF 容器格式與加密管線（NKSeed）

狀態：**已完整破解並驗證**（2026-12-19）
原始依據：`CW.EXE.c`（Hex-Rays 反編譯，VA 為完整位址）、`CW.EXE` 二進位常數表。

## 1. CMF 區塊形式（三種）

| 形式 | 檔案 | 結構 |
|---|---|---|
| (a) inline DAT | `DAT/DAT<n>/DAT<n>.CMF`（`<n>` 檔名，目錄為 `n//500`） | `104 B` 標題 + `N × 528 B` 條目 + payload 區 |
| (b) UNC_HEADER | `DAT/UNC_HEADER.CMF`（= `DAT/HEADER.CMF`，md5 `e79f6d38f66b273587d03370bdc6e248`） | `u32 count=34139`，後接 `count` 筆 1168 B 或 640 B 記錄 |
| (c) SCRIPT_PACK | `DAT/SCRIPT_PACK.CMF` | 同 (a) inline，9,479 條目，payload 用 NKSeed |

### (a)/(c) inline 佈局

```
0x000  wchar_t title[50]        "COMBINE FILE ver. 1.0"（0xFEFE 填滿）
0x064  u32   entry_count        混淆：dec_u32 = _rot(b4) ^ K_ENTRY[0]
0x068  N × 528-byte entry       每筆以 K_ENTRY 混淆（見 §2）
          wchar_t name[255]     UTF-16LE，NUL 結尾，填到 510 B
          u32 raw_size, u32 comp_size, u32 data_offset
          u8  flag (1=壓縮, 0=原樣), pad[3]
接著 payload 區；data_offset 相對 payload 起始（= 104 + N×528）
```

### (b) UNC_HEADER 記錄

每筆記錄以 UTF-16LE 字串 `COMBINE FILE ver. 1.0`（104 B 標題）開頭：

```
1168 B 記錄 = 標題(104) + 條目1(528) + 條目2(528) + 尾欄(8)   # 2 條目（33,461 筆）
 640 B 記錄 = 標題(104) + 條目1(528) + 尾欄(8)                # 1 條目（678 筆）
尾欄 = u32 crc32(該 DAT 檔) + u32 DAT 索引
```
- 共 34,139 記錄 → **67,600 條目**；`DAT 索引` 唯一（34,139 個）。
- 0 筆缺檔；CRC32 抽樣 50/50 與 `DAT/DAT{n//500}/DAT{n}.CMF` 內容相符。
- 索引 JSON：`docs/index/unc_header.json`（6.7 MB）。

## 2. 混淆鍵（CNKBLMain ctor 種下）

| 常數 | 地址 | 值（3×u32 LE） | 用途 |
|---|---|---|---|
| `K_TABLE` | `dword_1D2E048` | `-2106799432, 1185073138, -1864615171` | 表頭/表項 XOR（a4=1 字節重排） |
| `K_ENTRY` | `dword_1D2E058` | `-1399622946, -2073448703, -600218993` | 528-B 條目 + count 欄 |
| `K_INDEX` | `dword_1D2E068` | `-1742230326, -2109233506, -548988469` | （reader 未用） |

條目解碼（`tools/cmf.py: dec_entry`）：
```
rot(c) = (c0<<24)|(c2<<16)|(c1<<8)|c3
plain_w[off] = rot(raw_w[off]) ^ K_ENTRY[(off>>2) % 3]        for off in 0..528 step 4
count = rot(raw[100:104]) ^ K_ENTRY[0]
```

`sub_501B10`（CNKBLUtil::XORDecrypt）兩種模式：
- `a4=1`：每 4 B 先做 `rot` 重排，再 XOR 鍵字；末段 <4 B 逐字節 XOR。
- `a4=0`：直接 LE XOR。

## 3. NKSeed payload 管線（SCRIPT 系列）

`CNKBLCombineFileManager::LuaFileEncryption`（~3122800）／`LuaFileDecryption`（~3122838）：

```
寫入： raw --zlib--> comp --sub_501B10(a4=1,K_TABLE)--> XOR --PKCS#7--> SEED-CBC --> blob
讀取： blob --SEED-CBC(IV=硬編碼)--> 去 PKCS#7 --sub_501B10(a4=1,K_TABLE)--> zlib_inflate --> raw
```
實際對應函式：`sub_13BE460`(encrypt, mode1) / `sub_13BE820`(decrypt, mode0)，
皆經 `sub_13BC8B0`（state init）→ `sub_13BD3C0`（CBC）→ `sub_13BD560`（tag/pad）→ `sub_13BC860`（word→byte 展開）。

### SEED 分組密碼（KISA SEED / RFC 4269）
- 16 回合、4×32-bit 大端字；`G(x)=S0[x&ff]^S1[(x>>8)&ff]^S2[(x>>16)&ff]^S3[(x>>24)&ff]`。
- **金鑰是寫死在 `sub_13BC8B0` 的固定鍵**；32 個回合金鑰為常數（見 `tools/seed/__init__.py: ROUND_KEYS`）。
- CW.EXE 輸出端把兩個半部對調（`sub_13BAA50` 尾段），與標準 RFC 4269 差一個 8-byte swap —— 已在 `encrypt_block/decrypt_block` 復刻。
- **CBC IV**（= `state[1..4]` 由 `sub_13BC8B0` 設定）：`29aacc72ca7d932a312261242591bae2`。
- S-box：`dword_1A0DB60/S0` @ file `0x160C160`、`1A0DF60/S1` @ `0x160C560`、
  `1A0E360/S2` @ `0x160C960`、`1A0E760/S3` @ `0x160CD60`。其中
  `S2[x]=rol16(S0[x])`、`S3[x]=rol16(S1[x])`（已驗證），所以只需 S0、S1。
- `unk_1D0FC0C` @ file `0x190D60C` = `349f9914acd27a319eea52864971b5d1`（= `KEY_A`）；
  `unk_1D0FC1C` @ `0x190D61C` = `84acdd318954ff29a35c60ee07fa7416`（= `KEY_B`）。傳入但 state init 不採用。

### 驗證結果
| 對象 | 條目數 | 結果 |
|---|---|---|
| 全部 `DAT/**/*.CMF` 條目表 | 34,159 檔 / 67,631 條目 | 條目解碼 100% 正常 |
| `DAT/SCRIPT_PACK.CMF` NKSeed 解碼 | 9,479（7,972 LUA、1,470 TET、33 XET、4 FX） | **9,479/9,479 ok，全部 raw_size 吻合**，共 343,635,028 B |
| `DAT/SCRIPT/*.CMF` NKSeed 解碼 | 5,063 檔 / 9,832 條目 | **9,832/9,832 ok（0 error / 0 size mismatch）** |
| `DAT/SCRIPT_PACK.LUA` 與 `DAT/SCRIPT/*.CMF` CRC32 | 4,855 個 DAT | 抽樣 200/200 CRC 相符 |

### 工具
- `tools/cmf.py` — 容器 reader（`parse_dat`, `read`, `xor_crypt`, `dec_entry/enc_entry`, `decode_wstr`）。
- `tools/seed/__init__.py` + `tools/seed/sboxes.py` — 純 Python KISA SEED（固定鍵）＋ CBC＋PKCS#7。
- `tools/nkseed.py` — 高階 `decode_payload/encode_payload`（= SEED-CBC→unpad→XOR→zlib）。
- `tools/verify_script_pack.py` — 全量驗證腳本（133 s 跑完 9,479 條目）。
