#!/usr/bin/env python3
"""Add train numbers and platforms (rail.co.il) to data/data.json.

  add_train_info.py data/data.json tools/train_info.json                  add saved info
  add_train_info.py data/data.json tools/train_info.json rail_trips*.json  merge in scraped files first

The official timetable stays the source of all times. A scraped train is matched to an
official one when at least 80% of its listed stops agree to within a minute (some scraped
lists end at the searched station, so the official train may have more). Run after build_data.py.
"""
import datetime as dt, json, re, sys
from collections import Counter, defaultdict

def squash(s):
    return re.sub(r'[^א-ת]', '', s).replace('יי', 'י')
ALIAS = {'נמלהתעופהבןגוריוןנתבג': 'נתבג', 'תלאביבסבידורמרכז': 'תלאביבמרכז',
 'בארשבעצפוןהאוניברסיטה': 'בארשבעצפון', 'ראשוןלציוןמשהדין': 'רשלצמשהדין', 'בתיםאליכהןיוספטל': 'בתיםאליכהןיוספטל',
 'הודהשרוןסוקולוב': 'הודהשרון', 'כפרסבאנורדאו': 'כפרסבא', 'פתחתקווהסגולה': 'סגולה', 'פתחתקווהקריתאריה': 'קריתאריה',
 'בתיםהקוממיות': 'בתיםקוממיות', 'קריתמלאכיואב': 'קריתמלאכי', 'חיפהמרכזהשמונה': 'חיפהמרכז', 'חיפהבתגלים': 'בתגלים', 'חיפהחוףהכרמל': 'חוףהכרמל', 'חוצותהמפרץ': 'חוצותמפרץ'}

def load(f):                                       # one search result, or a bundle of several
    j = json.load(open(f, encoding='utf-8-sig')); return j.get('files', [j])

def read_raw(files):
    """-> {number: {'stops': [[name, minutes]], 'plat': {name: platform}}} for direct trips."""
    out = {}
    for f in files:
        for t in [t for x in load(f) for t in x['trips']]:
            if t['transfers']: continue            # the first train of a transfer trip has no number
            r = out.setdefault(t['trainNumber'], {'stops': [], 'plat': {}}); prev = 0; stops = []
            for s in t['stops']:
                h, m = map(int, s['time'].split(':')); v = h * 60 + m
                while v < prev - 720: v += 1440
                prev = v; stops.append([s['station'], v])
                p = re.search(r'\d+', s['platform'] or '')
                if p:
                    old = r['plat'].get(s['station'])
                    if old and old != int(p[0]): print('platform conflict', t['trainNumber'], s['station'], old, p[0])
                    r['plat'][s['station']] = int(p[0])
            if len(stops) > len(r['stops']): r['stops'] = stops
    return out

def main(data, saved, *raw):
    D = json.load(open(data))
    if raw:                                        # newly scraped trains update the saved ones, the rest stay
        try: old = json.load(open(saved))
        except FileNotFoundError: old = {'seen': '', 'trains': {}}
        for num, r in read_raw(raw).items():
            o = old['trains'].get(num, {'stops': [], 'plat': {}})
            old['trains'][num] = {'stops': r['stops'], 'plat': {**o['plat'], **r['plat']}}
        old['seen'] = max([old['seen']] + [x['meta']['date'] for f in raw for x in load(f)])
        json.dump(old, open(saved, 'w'), ensure_ascii=False, separators=(',', ':'))
    I = json.load(open(saved)); idx = {squash(s[0]): i for i, s in enumerate(D['stations'])}; missing = Counter()
    def sid(n):
        k = squash(n); i = idx.get(ALIAS.get(k, k))
        if i is None: missing[n] += 1
        return i
    start = dt.date.fromisoformat(D['start'])
    weekday = [(start + dt.timedelta(i)).weekday() not in (4, 5) for i in range(D['days'])]   # Sunday-Thursday
    trips = []
    for n, (p, c, base, tt) in enumerate(D['trips']):
        if not any(b == '1' and w for b, w in zip(D['cals'][c], weekday)): continue
        t, o = base, {}
        for i, s in enumerate(D['patterns'][p]): a = t + tt[2*i]; t = a + tt[2*i+1]; o[s] = (a / 60, t / 60)
        trips.append((n, o))
    cand = []
    for num, r in I['trains'].items():
        q = [(sid(s), m) for s, m in r['stops']]
        for n, o in trips:
            hit = sum(s in o and any(abs((m - x + 720) % 1440 - 720) <= 1 for x in o[s]) for s, m in q)
            if hit >= .8 * len(q): cand.append((-hit / len(q), len(o) - hit, num, n))
    # best matches first; a number is used once per day, and a trip gets one number
    info, days = {}, defaultdict(set)
    for _, _, num, n in sorted(cand):
        on = {i for i, b in enumerate(D['cals'][D['trips'][n][1]]) if b == '1' and weekday[i]}
        if n in info or days[num] & on: continue
        days[num] |= on; info[n] = [num, {sid(s): p for s, p in I['trains'][num]['plat'].items()}]
    used = set(days)
    D['info'], D['infoSeen'] = info, I['seen']
    json.dump(D, open(data, 'w'), ensure_ascii=False, separators=(',', ':'))
    print(f"{len(used)} of {len(I['trains'])} scraped trains matched, covering {len(info)} timetable entries")
    print('unmatched trains:', sorted(set(I['trains']) - used) or 'none'); print('unknown stations:', dict(missing) or 'none')

if __name__ == '__main__': main(*sys.argv[1:])
