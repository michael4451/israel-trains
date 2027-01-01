#!/usr/bin/env python3
"""Add a whole week of train numbers and platforms (rail.co.il search lists) to data/data.json.

  add_week_info.py data/data.json tools/train_week.json                  add the saved week
  add_week_info.py data/data.json tools/train_week.json rail_week*.json  save a newly collected week first

Every listed train is matched to the official train of that date with the same arrival time and (to
within 5 minutes) the same departure time. Platforms can differ per weekday: info = [number, platforms,
{weekday: platforms that differ}]. The official feed has one time per station, so trains that wait at
Savidor get their real departure time from the lists. Run after build_data.py and add_train_info.py.
"""
import datetime as dt, json, re, sys
from collections import Counter, defaultdict

STATION = {4600: 'תל אביב השלום', 400: 'מודיעין מרכז', 8600: 'נתב"ג', 680: 'ירושלים יצחק נבון', 7300: 'באר שבע צפון', 9650: 'נתיבות', 3700: 'תל אביב מרכז'}
WAITS = 3700
mins = lambda s: int(s[:2]) * 60 + int(s[3:])

def main(data, saved, *raw):
    D = json.load(open(data))
    if raw:
        out = []
        for f in raw:
            for s in json.load(open(f, encoding='utf-8-sig'))['searches']:
                out.append([s['date'], s['from'], s['to'], [[t[0], mins(t[1]), mins(t[2])] + [int((re.search(r'\d+', p or '') or ['0'])[0]) for p in t[3:5]] for t in s['trains'] if not t[5]]])   # t[5]: trips with a change
        json.dump(out, open(saved, 'w'), separators=(',', ':'))
    names = [s[0] for s in D['stations']]; sid = {k: names.index(v) for k, v in STATION.items()}; start = dt.date.fromisoformat(D['start'])
    trips = []
    for p, c, t, tt in D['trips']:
        a, d = [], []
        for k in range(0, len(tt), 2): t += tt[k]; a.append(t); t += tt[k + 1]; d.append(t)
        trips.append((D['patterns'][p], D['cals'][c], a, d))
    sure = defaultdict(Counter)                     # second round: trains that run side by side go by their unmistakable matches
    for _ in range(2):
        only = defaultdict(Counter)
        nums, plats, waits, extra, pairs, missing = defaultdict(Counter), defaultdict(dict), defaultdict(Counter), defaultdict(set), 0, 0
        for date, fr, to, trains in json.load(open(saved)):
            i, a, b = (dt.date.fromisoformat(date) - start).days, sid[fr], sid[to]; cand = defaultdict(list)
            for shift, day in ((0, i), (-1440, i - 1)):                      # the day before covers trains running past midnight
                for n, (q, cal, ar, de) in enumerate(trips):
                    if day < 0 or cal[day] != '1' or a not in q or b not in q or q.index(a) > q.index(b): continue
                    v = de[q.index(a)] // 60 + shift
                    if 0 <= v < 1440: cand[(ar[q.index(b)] // 60 + shift) % 1440].append([v, n, (start + dt.timedelta(day)).isoweekday() % 7])
            for num, dep, arr, pa, pb in sorted(trains, key=lambda t: t[1]):
                c = min((x for x in cand[arr] if abs(x[0] - dep) <= 5), key=lambda x: (abs(x[0] - dep), -sure[x[1]][num]), default=None)
                if not c: extra[num].add(f'{date} {fr}>{to} {dep // 60:02}:{dep % 60:02}'); continue
                if sum(abs(x[0] - dep) == abs(c[0] - dep) for x in cand[arr]) == 1: only[c[1]][num] += 1
                cand[arr].remove(c); pairs += 1; v, n, wd = c; nums[n][num] += 1
                for s, p in ((a, pa), (b, pb)):
                    if p: plats[n].setdefault(s, {})[wd] = p
                if fr == WAITS: waits[n][dep - v] += 1
            missing += sum(map(len, cand.values()))
        sure = only
    vary = 0
    for n, c in nums.items():
        if len(c) > 1: print('several numbers for one train', n, dict(c))
        old = D['info'].get(str(n), ['', {}]); base = dict(old[1]); diff = defaultdict(dict)
        for s, by in plats[n].items():
            base[str(s)] = top = Counter(by.values()).most_common(1)[0][0]
            for wd, p in by.items():
                if p != top: diff[str(wd)][str(s)] = p; vary += 1
        D['info'][str(n)] = [c.most_common(1)[0][0], base] + ([diff] if diff else [])
    for n, c in waits.items():
        if len(c) > 1: print('different waits for one train', n, dict(c))
        w = c.most_common(1)[0][0] * 60; k = trips[n][0].index(sid[WAITS]); tt = D['trips'][n][3]
        if w and tt[2 * k + 2] > w: tt[2 * k + 1] += w; tt[2 * k + 2] -= w
    D['infoSeen'] = max(s[0] for s in json.load(open(saved)))
    json.dump(D, open(data, 'w'), ensure_ascii=False, separators=(',', ':'))
    print(f'{pairs} listed trains matched, {missing} official trains not listed, {len(nums)} timetable entries numbered, {vary} platforms differ by weekday')
    print('listed but not in the official timetable:', {k: sorted(v) for k, v in extra.items()})

main(*sys.argv[1:])
