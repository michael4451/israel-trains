#!/usr/bin/env python3
"""Build data/map.json (roads, towns, parks, water, place names) from fetch_map.py output.
  build_map.py DIR data/data.json data/map.json        DIR holds roads/areas/land/water/places.json
"""
import json, math, sys, time
from collections import defaultdict
import shapely
from shapely.geometry import shape, LineString, box
from shapely.ops import linemerge, unary_union

T0 = time.time()
KX, KY = math.cos(math.radians(31.8)) * 111320, 110900
m = lambda g: shapely.transform(g, lambda a: a * [KX, KY])            # degrees -> metres
def enc(cs):
    out, px, py = [], 0, 0
    for x, y in cs:
        x, y = round(x / KX * 1e4), round(y / KY * 1e4)
        if out and (x, y) == (px, py): continue
        out += [x - px, y - py]; px, py = x, y
    return out
def parts(g): return list(g.geoms) if hasattr(g, 'geoms') else [g]
def polys(gs, grow, tol, least):
    """Merge areas, close gaps narrower than 2*grow, drop specks. -> [[ring, hole...]...]"""
    g = shapely.simplify(shapely.make_valid(shapely.simplify(gs, 2)), 1)
    u = shapely.get_parts(shapely.union_all(shapely.buffer(g, grow, quad_segs=2)))
    u = shapely.get_parts(shapely.make_valid(shapely.simplify(shapely.buffer(shapely.simplify(u, 2), -grow, quad_segs=2), tol)))
    out = []
    for p in u:
        if p.geom_type == 'Polygon' and p.area >= least:
            out.append([enc(r.coords) for r in [p.exterior] + [h for h in p.interiors if shapely.Polygon(h).area >= least]])
    print(f'{time.time() - T0:.0f}s', len(out), 'areas', flush=True)
    return out

def main(d, data, out):
    L = lambda n: json.load(open(f'{d}/{n}.json')); G = lambda r: m(shape(r['g']))
    D = json.load(open(data)); cells = set()     # 2.5 km squares within about 5 km of a railway
    for t in D['tracks']:
        x = y = 0
        for i in range(0, len(t), 2):
            x += t[i]; y += t[i+1]; cx, cy = int(x / 1e5 * KX // 2500), int(y / 1e5 * KY // 2500)
            cells |= {(cx + a, cy + b) for a in range(-2, 3) for b in range(-2, 3)}
    R = defaultdict(list)
    for r in L('roads'):
        c = r['class']
        if c == 'tertiary':
            x, y = r['g']['coordinates'][0][:2] if r['g']['type'] == 'LineString' else r['g']['coordinates'][0][0][:2]
            if (int(x * KX // 2500), int(y * KY // 2500)) not in cells: continue
        g = G(r)
        R[{'motorway': 0, 'trunk': 0, 'primary': 1, 'secondary': 2, 'tertiary': 3}[c]] += [p for p in parts(g) if p.geom_type == 'LineString']
    roads = [[enc(l.simplify(t).coords) for l in parts(linemerge(R[k])) if l.length > lo] for k, t, lo in ((0, 12, 12), (1, 12, 12), (2, 14, 12), (3, 14, 25))]
    print(f'{time.time() - T0:.0f}s roads', flush=True)
    A, W = L('areas'), L('water')
    area = lambda f, src: [G(r) for r in src if 'Polygon' in r['g']['type'] and f(r)]
    towns = polys(area(lambda r: r['subtype'] in ('residential', 'developed', 'education', 'medical'), A), 45, 18, 30000)
    parks = polys(area(lambda r: r['class'] == 'park' or r['subtype'] == 'golf', A), 10, 14, 15000)
    woods = polys(area(lambda r: r['subtype'] == 'forest', L('land')), 25, 25, 60000)
    reserves = polys(area(lambda r: r['class'] == 'nature_reserve', A), 10, 50, 300000)
    sea = polys(area(lambda r: r['subtype'] == 'ocean', W), 1, 18, 0)
    lakes = polys(area(lambda r: r['subtype'] not in ('ocean', 'human_made'), W), 5, 15, 15000)
    P = []
    for r in L('places'):
        n = r['names'] or {}; c = dict(n.get('common') or []); he, en = c.get('he') or n.get('primary'), c.get('en') or n.get('primary')
        pop = r['population'] or 0; rank = {'city': 4, 'town': 3, 'village': 1}.get(r['class'], 0)
        if r['class'] is None: continue
        if pop >= 150000 and r['class'] == 'city': rank = 5
        elif pop >= 90000 and r['class'] == 'town': rank = 4
        x, y = r['g']['coordinates']; P.append([he, en, round(x, 4), round(y, 4), rank, pop])
    P.sort(key=lambda p: (-p[4], -p[5])); seen = set(); places = []
    for p in P:
        k = (''.join(ch for ch in p[1].lower() if ch.isalpha()), round(p[2] / .4), round(p[3] / .4))
        if k not in seen: seen.add(k); places.append(p[:5])
    M = dict(sea=sea, lakes=lakes, reserves=reserves, woods=woods, parks=parks, towns=towns, roads=roads, places=places)
    json.dump(M, open(out, 'w'), ensure_ascii=False, separators=(',', ':'))
    for k, v in M.items(): print(k, [len(x) for x in v] if k == 'roads' else len(v), len(json.dumps(v)) // 1024, 'KB')
    print([p[1] for p in places[:30]])

if __name__ == '__main__': main(*sys.argv[1:])
