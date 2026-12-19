#!/usr/bin/env python3
"""Helper to search the pre-extracted SCRIPT_PACK Lua string dump.

The dump (docs/index/sp_lua_strings.jsonl.gz) has one JSON object per LUA
entry: {"name", "size", "ok", "protos", "strings":[...]}.
"""
import gzip, json, sys

def load(path='docs/index/sp_lua_strings.jsonl.gz'):
    for line in gzip.open(path, 'rt', encoding='utf-8'):
        yield json.loads(line)

if __name__ == '__main__':
    kws = sys.argv[1:]
    for r in load():
        ss = r.get('strings', [])
        if any(k in s for s in ss for k in kws) if kws else False:
            hit = [s for s in ss if any(k in s for k in kws)]
            print(r['name'], len(ss), hit[:8])
