#!/usr/bin/env python3
"""Sweep every .X entry in UNC_HEADER: parse the scene, record a compact summary.

Usage:
  sweep_x.py index  [OUT]     -> JSONL of per-file summaries (default docs/index/x_index.jsonl)
  sweep_x.py export OUTDIR    -> write parsed scene JSON (.json.gz) for each .X
  sweep_x.py glb OUTDIR [GLOB] -> write binary glTF 2.0 (.glb) for each .X mesh

The index entry is one JSON object per line:
  {"dat":N,"name":"...","kind":"bzip|txt|zlibtxt|zlibbzip","fmt":"bin|txt",
   "ok":true,"meshes":M,"verts":V,"faces":F,"mats":K,"textures":[...],
   "frames":..., "animSets":..., "skinned":bool,"error":null}
"""
import gzip
import json
import os
import struct
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cmf
import xmesh
import xparse


def walk(node, out):
    """Collect (type, name, children) from the xparse tree."""
    if isinstance(node, dict):
        out.append(node)
        for c in node.get('children', []) or []:
            walk(c, out)


def summarize(scene):
    meshes = verts = faces = mats = 0
    textures = []
    frames = 0
    anim_sets = 0
    skinned = False
    type_counts = {}

    def rec(node):
        nonlocal meshes, verts, faces, mats, frames, anim_sets, skinned
        t = node.get('type')
        type_counts[t] = type_counts.get(t, 0) + 1
        data = node.get('data') or {}
        if t == 'Mesh':
            meshes += 1
            verts += data.get('nVertices', 0) or 0
            faces += data.get('nFaces', 0) or 0
        elif t == 'Frame':
            frames += 1
        elif t == 'AnimationSet':
            anim_sets += 1
        elif t == 'SkinWeights':
            skinned = True
        elif t == 'TextureFilename':
            fn = data.get('filename')
            if fn:
                textures.append(fn)
        for c in node.get('children', []) or []:
            rec(c)

    root = scene.get('root')
    if isinstance(root, list):
        for node in root:
            if isinstance(node, dict):
                rec(node)
    elif isinstance(root, dict):
        rec(root)
    return {'meshes': meshes, 'verts': verts, 'faces': faces,
            'textures': textures[:32], 'nTextures': len(textures),
            'frames': frames, 'animSets': anim_sets, 'skinned': skinned,
            'types': type_counts}


def iter_x(cache=True):
    idx = json.load(open('docs/index/unc_header.json'))
    last_dat = None
    d = by_name = None
    for rec in idx:
        dat = rec['dat']
        if dat != last_dat:
            path = 'DAT/DAT%d/DAT%d.CMF' % (dat // 500, dat)
            d = cmf.parse_dat(path)
            by_name = {e.name: e for e in d.entries}
            last_dat = dat
            if not cache:
                d = cmf.parse_dat(path)
                by_name = {e.name: e for e in d.entries}
        for ent in rec['entries']:
            name = ent[0]
            if not name.upper().endswith('.X'):
                continue
            e = by_name.get(name)
            if e is None:
                continue
            yield dat, name, d, e


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'index'
    if cmd == 'index':
        out = sys.argv[2] if len(sys.argv) > 2 else 'docs/index/x_index.jsonl'
        retry = '--retry' in sys.argv
        prev = {}
        if retry and os.path.exists(out):
            for line in open(out):
                r = json.loads(line)
                prev[(r['dat'], r['name'])] = r
        ok = bad = 0
        t0 = time.time()
        f = open(out, 'w')
        for i, (dat, name, d, e) in enumerate(iter_x()):
            old = prev.get((dat, name))
            if old is not None and old.get('ok'):
                f.write(json.dumps(old, ensure_ascii=False) + '\n')
                ok += 1
                continue
            row = {'dat': dat, 'name': name}
            try:
                blob = d.read(e)
                kind, raw = xmesh.unpack_any(blob)
                row['kind'] = kind
                sc = xparse.parse_x(raw)
                row['fmt'] = sc['format']
                row.update(summarize(sc))
                row['ok'] = True
                ok += 1
            except Exception as ex:
                row['ok'] = False
                row['error'] = type(ex).__name__ + ': ' + str(ex)[:160]
                bad += 1
            f.write(json.dumps(row, ensure_ascii=False) + '\n')
            if (i + 1) % 500 == 0:
                f.flush()
                print('  %d ok=%d bad=%d %.1fs' % (i + 1, ok, bad, time.time() - t0))
        f.close()
        print('DONE ok=%d bad=%d elapsed=%.1fs' % (ok, bad, time.time() - t0))
        return
    if cmd == 'export':
        outdir = sys.argv[2]
        pat = sys.argv[3].upper() if len(sys.argv) > 3 else ''
        os.makedirs(outdir, exist_ok=True)
        ok = bad = 0
        t0 = time.time()
        for dat, name, d, e in iter_x():
            if pat and pat not in name.upper():
                continue
            try:
                kind, raw = xmesh.unpack_any(d.read(e))
                sc = xparse.parse_x(raw)
                with gzip.open(os.path.join(outdir, name + '.json.gz'), 'wt', encoding='utf-8') as f:
                    json.dump(sc, f, ensure_ascii=False)
                ok += 1
            except Exception as ex:
                bad += 1
                with open(os.path.join(outdir, name + '.err'), 'w') as f:
                    f.write(type(ex).__name__ + ': ' + str(ex))
            if (ok + bad) % 500 == 0:
                print('  %d ok=%d bad=%d %.1fs' % (ok + bad, ok, bad, time.time() - t0))
        print('DONE ok=%d bad=%d elapsed=%.1fs' % (ok, bad, time.time() - t0))
        return
    if cmd == 'glb':
        import xglb
        outdir = sys.argv[2]
        pat = sys.argv[3].upper() if len(sys.argv) > 3 else ''
        os.makedirs(outdir, exist_ok=True)
        ok = bad = 0
        t0 = time.time()
        for dat, name, d, e in iter_x():
            if pat and pat not in name.upper():
                continue
            try:
                kind, raw = xmesh.unpack_any(d.read(e))
                sc = xparse.parse_x(raw)
                g = xglb.scene_to_glb(sc)
                with open(os.path.join(outdir, name[:-2] + '.glb'), 'wb') as f:
                    f.write(g)
                ok += 1
            except Exception as ex:
                bad += 1
                with open(os.path.join(outdir, name + '.err'), 'w') as f:
                    f.write(type(ex).__name__ + ': ' + str(ex))
            if (ok + bad) % 200 == 0:
                print('  %d ok=%d bad=%d %.1fs' % (ok + bad, ok, bad, time.time() - t0))
        print('DONE ok=%d bad=%d elapsed=%.1fs' % (ok, bad, time.time() - t0))
        return


if __name__ == '__main__':
    main()
