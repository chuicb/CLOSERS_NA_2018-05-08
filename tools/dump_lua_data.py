#!/usr/bin/env python3
"""Run the Lua 5.1 data VM over every .LUA entry in DAT/SCRIPT_PACK.CMF.

Usage:
  dump_lua_data.py stats                 -> summary to stdout (pass/fail per file)
  dump_lua_data.py dump OUTDIR [GLOB]    -> per-LUA JSON (gzip) under OUTDIR
  dump_lua_data.py list-fail             -> list failing entries
"""
import gzip
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cmf
import lua_data


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'stats'
    d = cmf.parse_dat('DAT/SCRIPT_PACK.CMF')
    lua = [e for e in d.entries if e.name.upper().endswith('.LUA')]
    if cmd == 'stats':
        ok = 0
        fails = []
        t0 = time.time()
        for i, e in enumerate(lua):
            try:
                lua_data.chunk_to_data(d.read(e), max_steps=300_000_000)
                ok += 1
            except Exception as ex:
                fails.append((e.name, type(ex).__name__ + ': ' + str(ex)[:80]))
            if (i + 1) % 500 == 0:
                print('  %d/%d ok=%d fail=%d %.1fs' % (i + 1, len(lua), ok, len(fails), time.time() - t0))
        print('TOTAL ok=%d fail=%d elapsed=%.1fs' % (ok, len(fails), time.time() - t0))
        for f in fails[:40]:
            print('FAIL', f[0], f[1])
        return
    if cmd == 'list-fail':
        for e in lua:
            try:
                lua_data.chunk_to_data(d.read(e), max_steps=300_000_000)
            except Exception as ex:
                print(e.name, '|', type(ex).__name__ + ': ' + str(ex)[:100])
        return
    if cmd == 'dump':
        outdir = sys.argv[2]
        pat = sys.argv[3].upper() if len(sys.argv) > 3 else ''
        os.makedirs(outdir, exist_ok=True)
        ok = fail = 0
        t0 = time.time()
        for e in lua:
            if pat and pat not in e.name.upper():
                continue
            out = os.path.join(outdir, e.name + '.json.gz')
            try:
                data = lua_data.chunk_to_data(d.read(e), max_steps=300_000_000)
                with gzip.open(out, 'wt', encoding='utf-8') as f:
                    json.dump(data, f, ensure_ascii=False)
                ok += 1
            except Exception as ex:
                fail += 1
                with open(out + '.err', 'w') as f:
                    f.write(type(ex).__name__ + ': ' + str(ex))
            if (ok + fail) % 500 == 0:
                print('  %d ok=%d fail=%d %.1fs' % (ok + fail, ok, fail, time.time() - t0))
        print('DONE ok=%d fail=%d elapsed=%.1fs' % (ok, fail, time.time() - t0))


if __name__ == '__main__':
    main()
