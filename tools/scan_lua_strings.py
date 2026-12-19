#!/usr/bin/env python3
"""Decode every LUA entry of a CMF container and dump {name: [strings]} as JSONL.

Used for keyword/physics searches across DAT/SCRIPT_PACK.CMF and DAT/SCRIPT/*.CMF.
"""
import glob, json, sys, time
sys.path.insert(0, 'tools')
import cmf, lua51

def handle(name, raw, out):
    rec = {'name': name, 'size': len(raw)}
    try:
        p = lua51.parse_chunk(raw)
        rec['ok'] = True
        rec['protos'] = 1
        ss = []
        seen = set()
        for q in lua51.iter_protos(p):
            for c in q.constants:
                if isinstance(c, bytes) and c not in seen:
                    seen.add(c); ss.append(c.decode('utf-8', 'replace'))
        rec['strings'] = ss
    except Exception as ex:
        rec['ok'] = False
        rec['err'] = str(ex)[:80]
        rec['strings'] = [s.decode('utf-8','replace') for s in
                          raw.replace(b'\x00', b' ').split(b' ')[:0]]
    out.write(json.dumps(rec, ensure_ascii=False) + '\n')

def main():
    src = sys.argv[1]
    dst = sys.argv[2]
    t0 = time.time(); n = 0
    with open(dst, 'w') as out:
        if src.endswith('.CMF') and src != 'DAT/SCRIPT_PACK.CMF':
            pass
        if src == 'DAT/SCRIPT_PACK.CMF':
            d = cmf.parse_dat(src)
            for e in d.entries:
                if not e.name.upper().endswith('.LUA'):
                    continue
                try:
                    raw = d.read(e)
                except Exception as ex:
                    out.write(json.dumps({'name': e.name, 'ok': False, 'err': str(ex)[:80]}) + '\n'); continue
                handle(e.name, raw, out); n += 1
                if n % 500 == 0: print(n, f'{time.time()-t0:.0f}s', flush=True)
        else:
            for f in sorted(glob.glob(src)):
                d = cmf.parse_dat(f)
                for e in d.entries:
                    if not e.name.upper().endswith('.LUA'):
                        continue
                    try:
                        raw = d.read(e)
                    except Exception as ex:
                        continue
                    handle(e.name, raw, out); n += 1
                    if n % 1000 == 0: print(n, f'{time.time()-t0:.0f}s', flush=True)
    print('done', n, f'{time.time()-t0:.0f}s')

if __name__ == '__main__':
    main()
