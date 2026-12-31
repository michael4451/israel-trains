#!/usr/bin/env python3
"""Build data/data.json from the Israeli GTFS feed + OpenStreetMap rails.

  build_data.py GTFS.zip rails.json land.geojson lakes.geojson data/data.json

rails.json comes from fetch_rails.py.
"""
import csv, datetime as dt, heapq, io, json, math, re, sys, zipfile
from collections import defaultdict

RAIL_AGENCY = '2'
KX = math.cos(math.radians(31.8)) * 111320
KY = 110900
def xy(p): return (p[0] * KX, p[1] * KY)           # lon,lat -> metres
def dist(a, b): return math.hypot(a[0] - b[0], a[1] - b[1])

def simplify(pts, tol):
    """Douglas-Peucker on lon/lat points, tolerance in metres."""
    if len(pts) < 3: return pts
    m = [xy(p) for p in pts]; keep = {0, len(pts) - 1}; st = [(0, len(pts) - 1)]
    while st:
        i, j = st.pop(); a, b = m[i], m[j]; dx, dy = b[0]-a[0], b[1]-a[1]; L = dx*dx + dy*dy
        best, bk = tol, None
        for k in range(i + 1, j):
            p = m[k]; t = 0 if not L else max(0, min(1, ((p[0]-a[0])*dx + (p[1]-a[1])*dy) / L))
            d = dist(p, (a[0] + t*dx, a[1] + t*dy))
            if d > best: best, bk = d, k
        if bk: keep.add(bk); st += [(i, bk), (bk, j)]
    return [pts[k] for k in sorted(keep)]

def enc(pts):
    """Delta-encoded integers, 1e-5 degrees."""
    out, px, py = [], 0, 0
    for lon, lat in pts:
        x, y = round(lon * 1e5), round(lat * 1e5); out += [x - px, y - py]; px, py = x, y
    return out

# ---------- timetable ----------
def load_gtfs(path):
    z = zipfile.ZipFile(path)
    def rows(n): return csv.DictReader(io.TextIOWrapper(z.open(n), 'utf-8-sig'))
    routes = {r['route_id'] for r in rows('routes.txt') if r['agency_id'] == RAIL_AGENCY and r['route_type'] == '2'}
    trips = {t['trip_id']: t for t in rows('trips.txt') if t['route_id'] in routes}
    st = defaultdict(list)
    for s in rows('stop_times.txt'):
        if s['trip_id'] in trips:
            st[s['trip_id']].append((int(s['stop_sequence']), s['stop_id'], s['arrival_time'], s['departure_time']))
    used = {x[1] for v in st.values() for x in v}
    stops = {s['stop_id']: s for s in rows('stops.txt') if s['stop_id'] in used}
    svc = defaultdict(set); need = {t['service_id'] for t in trips.values()}
    days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
    pd = lambda s: dt.datetime.strptime(s, '%Y%m%d').date()
    for c in rows('calendar.txt'):
        if c['service_id'] in need:
            d, e = pd(c['start_date']), pd(c['end_date'])
            while d <= e:
                if c[days[d.weekday()]] == '1': svc[c['service_id']].add(d)
                d += dt.timedelta(1)
    if 'calendar_dates.txt' in z.namelist():
        for c in rows('calendar_dates.txt'):
            if c['service_id'] in need:
                (svc[c['service_id']].add if c['exception_type'] == '1' else svc[c['service_id']].discard)(pd(c['date']))
    en = {}
    if 'translations.txt' in z.namelist():
        for r in rows('translations.txt'):
            if (r.get('language') or r.get('lang') or '').upper() == 'EN':
                k = r.get('field_value') or r.get('trans_id') or r.get('record_id')
                if k: en[k] = r['translation']
    return trips, st, stops, svc, en

# The feed's English names are inconsistent or missing; these replace them.
EN = {'37294': 'Rishon LeZion Moshe Dayan', '37298': 'Rishon LeZion HaRishonim', '37306': 'Ben Gurion Airport', '37292': 'Tel Aviv HaHagana',
 '37350': 'Tel Aviv HaShalom', '37358': 'Tel Aviv Savidor Center', '37360': 'Tel Aviv University', '42286': 'Jerusalem Navon',
 '37300': "Yavne West", '37328': 'Yavne East', '37316': 'Kiryat Gat', '37322': 'Beit Shemesh', '37326': 'Ashdod Ad Halom', '37312': "Be'er Sheva Center",
 '37314': "Be'er Sheva North", '37330': "Be'er Ya'akov", '37334': 'Lod Ganei Aviv', '37340': 'Kfar Chabad', '37342': 'Bat Yam Komemiyut',
 '37344': 'Bat Yam Yoseftal', '37352': 'Petah Tikva Segula', '37354': 'Petah Tikva Kiryat Arye', '37362': 'Herzliya', '37364': 'Beit Yehoshua',
 '37370': 'Caesarea-Pardes Hanna', '37376': 'Haifa Hof HaCarmel', '37378': 'Haifa Bat Galim', '37386': 'Hutzot HaMifratz', '37388': 'HaMifratz Central (coast line)',
 '42507': 'HaMifratz Central', '37392': 'Kiryat Haim', '41293': 'Kiryat Motzkin', '37394': "Modi'in Center", '37396': "Pa'atei Modi'in", '40581': 'Kfar Baruch',
 '40583': "Beit She'an", '40640': 'Netanya Sapir', '42416': "Ra'anana South", '42417': "Ra'anana West", '42418': 'Mazkeret Batya', '42419': 'Kiryat Malakhi',
 '37308': 'Lehavim-Rahat', '51789': 'Tira-Kochav Yair', '51791': 'Shomron-Tayibe', '37304': 'Kfar Saba', '37336': 'Ramla', '37384': 'Akko'}

def sec(t): h, m, s = t.split(':'); return int(h)*3600 + int(m)*60 + int(s)

# ---------- rails ----------
class Rails:
    def __init__(self, osm):
        self.pos, self.adj, self.draw = {}, defaultdict(list), []
        self.pos_ll = {}
        for w in osm:
            flags = {v for f in w['flags'] or [] for v in f['values']}
            if w['cls'] != 'standard_gauge' or flags & {'is_abandoned', 'is_disused', 'is_under_construction'}: continue
            raw = [(round(x, 7), round(y, 7)) for x, y in w['g']]; g = raw[:1]
            for a, b in zip(raw, raw[1:]):        # a point at least every 40 m, so trains can stop beside the station
                k = int(dist(xy(a), xy(b)) // 40) + 1
                g += [(a[0] + (b[0]-a[0])*i/k, a[1] + (b[1]-a[1])*i/k) for i in range(1, k)] + [b]
            for a, b in zip(g, g[1:]):
                self.pos[a], self.pos[b] = xy(a), xy(b); self.pos_ll[a], self.pos_ll[b] = a, b
                d = dist(xy(a), xy(b)); self.adj[a].append((b, d)); self.adj[b].append((a, d))
            self.draw.append(g)
        self.grid = defaultdict(list)
        for n, p in self.pos.items(): self.grid[int(p[0]//500), int(p[1]//500)].append(n)
    def near(self, p, r):
        cx, cy = int(p[0]//500), int(p[1]//500); k = int(r//500) + 1
        c = [(dist(self.pos[n], p), n) for i in range(-k, k+1) for j in range(-k, k+1) for n in self.grid.get((cx+i, cy+j), ())]
        return sorted(x for x in c if x[0] <= r)
    def ends(self, p):
        for r in (150, 300, 600, 1200):
            c = self.near(p, r)
            if c: return c
        return []
    def path(self, a, b):
        """Shortest path that never makes a turn sharper than 50 degrees."""
        goal = {n: d for d, n in self.ends(b)}; pq, best, prev = [], {}, {}
        for d, n in self.ends(a):
            heapq.heappush(pq, (d * 3, n, None)); best[n, None] = d * 3
        while pq:
            c, n, p = heapq.heappop(pq)
            if n == 'END':
                s, out = p, []
                while s: out.append(self.pos_ll[s[0]]); s = prev.get(s)
                return out[::-1], c
            if best.get((n, p), 9e9) < c: continue
            if n in goal: heapq.heappush(pq, (c + goal[n] * 3, 'END', (n, p)))
            P = self.pos[n]
            for m, w in self.adj[n]:
                if m == p: continue
                if p is not None:
                    q, r = self.pos[p], self.pos[m]; u, v = (P[0]-q[0], P[1]-q[1]), (r[0]-P[0], r[1]-P[1])
                    den = math.hypot(*u) * math.hypot(*v)
                    if den and (u[0]*v[0] + u[1]*v[1]) / den < 0.64: continue
                k = (m, n)
                if c + w < best.get(k, 9e9):
                    best[k] = c + w; prev[k] = (n, p); heapq.heappush(pq, (c + w, m, n))
        return None, None

# heap entries mix ints/None/'END' on ties, so wrap with a counter
_push, _pop, _n = heapq.heappush, heapq.heappop, [0]
class heapq:  # noqa
    @staticmethod
    def heappush(q, x): _n[0] += 1; _push(q, (x[0], _n[0], x))
    @staticmethod
    def heappop(q): return _pop(q)[2]

# ---------- land ----------
BOX = (33.2, 28.9, 36.8, 34.0)
def clip(ring):
    for ax, lim, sg in ((0, BOX[0], 1), (0, BOX[2], -1), (1, BOX[1], 1), (1, BOX[3], -1)):
        out = []; ins = lambda p: (p[ax] - lim) * sg >= 0
        for p, q in zip(ring, ring[1:] + ring[:1]):
            if ins(p): out.append(p)
            if ins(p) != ins(q):
                t = (lim - p[ax]) / (q[ax] - p[ax]); out.append([p[0] + t*(q[0]-p[0]), p[1] + t*(q[1]-p[1])])
        ring = out
        if not ring: break
    return ring
def polys(path):
    res = []
    for f in json.load(open(path))['features']:
        g = f['geometry']
        for poly in ([g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']):
            for ring in poly:
                r = clip([p[:2] for p in ring[:-1]])
                if len(r) > 2: res.append(enc(simplify(r + r[:1], 60)))
    return res

def main(gtfs, rails, land, lakes, out):
    trips, st, stops, svc, en = load_gtfs(gtfs)
    R = Rails(json.load(open(rails)))
    # several stop_ids (platforms) can share one station name
    name = lambda s: re.sub(r'\s+', ' ', stops[s]['stop_name'].replace("''", '"')).strip()
    names = sorted({name(s) for s in stops}); idx = {n: i for i, n in enumerate(names)}
    first = {}
    for s in stops: first.setdefault(name(s), stops[s])
    HE = {'השלום': 'תל אביב השלום', 'ירושלים/יצחק נבון': 'ירושלים יצחק נבון'}
    stations = [[HE.get(n, n), EN.get(first[n]['stop_id']) or en.get(first[n]['stop_name']) or n,
                 round(float(first[n]['stop_lon']), 5), round(float(first[n]['stop_lat']), 5)] for n in names]

    merged = defaultdict(set)
    for tid, seq in st.items():
        seq.sort(); s = tuple((idx[name(x[1])], sec(x[2]), sec(x[3])) for x in seq)
        if len(s) > 1: merged[s] |= svc[trips[tid]['service_id']]
    merged = {k: v for k, v in merged.items() if v}
    d0, d1 = min(min(v) for v in merged.values()), max(max(v) for v in merged.values())
    n = (d1 - d0).days + 1
    pats, cals, segs, T = {}, {}, {}, []
    for s, ds in sorted(merged.items(), key=lambda kv: kv[0][0][2]):
        stopsq = tuple(x[0] for x in s); p = pats.setdefault(stopsq, len(pats))
        bits = ''.join('1' if d0 + dt.timedelta(i) in ds else '0' for i in range(n)); c = cals.setdefault(bits, len(cals))
        base = s[0][2]; tt = []; prev = base
        for _, a, d in s: a = max(a, prev); d = max(d, a); tt += [a - prev, d - a]; prev = d
        T.append([p, c, base, tt])
        for a, b in zip(stopsq, stopsq[1:]): segs[a, b] = None
    geo, bad = [], []
    for a, b in segs:
        A, B = stations[a][2:], stations[b][2:]; path, cost = R.path(xy(A), xy(B)); direct = dist(xy(A), xy(B))
        if not path: bad.append((names[a], names[b], 'NO PATH')); path = [A, B]
        elif cost > 1.8 * direct + 2000: bad.append((names[a], names[b], f'{cost/1000:.1f}km vs {direct/1000:.1f}km direct'))
        geo.append([a, b, enc(simplify(path, 4))])
    data = dict(built=dt.date.today().isoformat(), start=d0.isoformat(), days=n, stations=stations, segs=geo,
                tracks=[enc(simplify(g, 6)) for g in R.draw], land=polys(land), lakes=polys(lakes),
                patterns=[list(p) for p in pats], cals=list(cals), trips=T)
    json.dump(data, open(out, 'w'), ensure_ascii=False, separators=(',', ':'))
    print(f'{len(stations)} stations, {len(T)} trips, {len(pats)} patterns, {len(geo)} segments, {d0}..{d1}')
    for b in bad: print('CHECK', *b)

if __name__ == '__main__': main(*sys.argv[1:])
