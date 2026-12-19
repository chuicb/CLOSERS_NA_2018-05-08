#!/usr/bin/env python3
"""Decode every entry of DAT/SCRIPT_PACK.CMF with nkseed.py and check raw_size."""
import json, sys, time
sys.path.insert(0, 'tools')
import cmf, nkseed

def main(path='DAT/SCRIPT_PACK.CMF', out='/tmp/sp_verify.json'):
    d = cmf.parse_dat(path)
    res = {'entries': len(d.entries), 'ok': 0, 'bad_size': 0, 'error': 0,
           'total_raw': 0, 'fails': [], 'by_ext': {}}
    t0 = time.time()
    for i, e in enumerate(d.entries):
        ext = e.name.rsplit('.', 1)[-1].upper() if '.' in e.name else ''
        b = res['by_ext'].setdefault(ext, [0, 0])
        b[0] += 1
        try:
            raw = nkseed.decode_payload(d.blob(e))
            if len(raw) == e.raw_size:
                res['ok'] += 1; res['total_raw'] += len(raw); b[1] += 1
            else:
                res['bad_size'] += 1
                if len(res['fails']) < 100:
                    res['fails'].append([e.name, 'size', len(raw), e.raw_size])
        except Exception as ex:
            res['error'] += 1
            if len(res['fails']) < 100:
                res['fails'].append([e.name, str(ex)[:80]])
        if i % 500 == 0:
            print(i, res['ok'], res['bad_size'], res['error'], f'{time.time()-t0:.0f}s', flush=True)
    res['seconds'] = round(time.time() - t0, 1)
    json.dump(res, open(out, 'w'), indent=1)
    print(json.dumps({k: v for k, v in res.items() if k != 'fails'}, indent=1))
    print('fails sample:', res['fails'][:10])

if __name__ == '__main__':
    main(*(sys.argv[1:2] + sys.argv[2:3]))
