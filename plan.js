'use strict';
// Trip planner: any station to any station, from the saved timetable. Uses app.js's data, map and panel.
const plan = { on: false, from: null, to: null, pick: null, text: '', list: [], key: '', open: false, last: null, playing: false };
const LEGS = ['y', 'v'];                  // colours of the 1st, 2nd, 3rd... train
const MAXTRAINS = 4;
let conns = null, connDay = -1;

/** Every hop between two stops from yesterday's late trains to the end of tomorrow, by departure time. */
function hops() {
  if (connDay === day) return conns;
  const all = around(); for (const t of tripsOn(day + 1)) all.push([t, DAY]);
  conns = []; all.forEach(([t, off], id) => { for (let i = 0; i < t.n - 1; i++) conns.push([t.dep[i] + off, t.arr[i + 1] + off, t, off, i, id]) });
  conns.sort((a, b) => a[0] - b[0] || a[1] - b[1]); connDay = day; return conns;
}
/** Best ways to b when leaving a on exactly this train: one per number of trains used. */
function ways(c, start, a, b) {
  const best = Array.from({ length: MAXTRAINS + 1 }, () => new Map()), on = new Map(), first = c[start]; let goal = Infinity;
  for (let n = start; n < c.length; n++) {
    const [d, r, t, off, i, id] = c[n]; if (d > goal + 1800 || d > first[0] + 6 * 3600) break;
    let b0 = on.get(id);
    for (let k = 1; k <= MAXTRAINS; k++) {
      if (!b0 || b0[k] == null) {
        if (k === 1 ? n !== start : !((best[k - 1].get(t.p[i])?.[0] ?? Infinity) + CHANGE <= d)) continue;
        if (!b0) on.set(id, b0 = []); b0[k] = i;
      }
      const s = t.p[i + 1]; if (s === a) continue;
      if (r < (best[k].get(s)?.[0] ?? Infinity)) { best[k].set(s, [r, t, off, b0[k], i + 1]); if (s === b) goal = Math.min(goal, r) }
    }
  }
  const out = [];
  for (let k = 1; k <= MAXTRAINS; k++) {
    if (!best[k].has(b)) continue; const legs = []; let s = b;
    for (let m = k; m > 0; m--) { const [, t, off, i, j] = best[m].get(s); legs.unshift({ t, off, i, j }); s = t.p[i] }
    out.push(finish(legs));
  }
  return out;
}
/** When two trains share several stations, change where there is most time, then at the busier station. */
function finish(legs) {
  for (let n = 0; n < legs.length - 1; n++) {
    const x = legs[n], y = legs[n + 1]; let top = null;
    for (let i = x.i + 1; i < x.t.n; i++) {
      const j = y.t.p.indexOf(x.t.p[i]); if (j < 0 || j >= y.j) continue;
      const w = y.t.dep[j] + y.off - x.t.arr[i] - x.off; if (w < CHANGE) continue;
      if (!top || w > top[0] || (w === top[0] && st[x.t.p[i]].rank > st[x.t.p[top[1]]].rank)) top = [w, i, j];
    }
    if (top) { x.j = top[1]; y.i = top[2] }
  }
  const a = legs[0], z = legs[legs.length - 1];
  return { legs, day, dep: a.t.dep[a.i] + a.off, arr: z.t.arr[z.j] + z.off };
}
/** o makes x pointless: leaves no earlier and arrives no later; an extra change must save real time. */
function beats(o, x) {
  const more = o.legs.length - x.legs.length; if (o === x || o.dep < x.dep) return false;
  return more > 0 ? o.arr + 1800 * more <= x.arr : o.arr <= x.arr - 300 * more && (o.dep > x.dep || o.arr < x.arr || more < 0);
}
function journeys(a, b, want = 8) {
  const c = hops(); let keep = [], lo = 0, hi = c.length; while (lo < hi) { const m = lo + hi >> 1; c[m][0] < time ? lo = m + 1 : hi = m }
  for (let n = lo; n < c.length && c[n][0] < time + DAY && keep.length < want + 3; n++) {
    if (c[n][2].p[c[n][4]] !== a) continue;
    for (const j of ways(c, n, a, b)) if (!keep.some(o => beats(o, j))) keep = keep.filter(x => !beats(j, x)).concat(j);
  }
  return keep.sort((x, y) => x.dep - y.dep || x.arr - y.arr).slice(0, want);
}

// ---- on the map ----
const shift = j => { const d = wrap(day - j.day); return (d > 3 ? d - 7 : d) * DAY };          // the viewed day may have moved on since the search
const legOf = t => route.j ? route.j.legs.findIndex(l => l.t === t) : -1;
function show(j) {
  const id = j ? j.legs.map(l => [l.t.id, l.i, l.j]).join() : '', r = plan.route; if (r.shown === id) return; r.shown = id; r.j = j; r.stops = new Set(); r.segs = []; r.paths = [];
  const keys = new Set([plan.from, plan.to]);
  if (j) j.legs.forEach((l, n) => {
    const s = []; for (let k = l.i; k < l.j; k++) s.push(segs.get(l.t.p[k] + '-' + l.t.p[k + 1])); for (let k = l.i; k <= l.j; k++) r.stops.add(l.t.p[k]);
    r.segs.push(...s); r.paths.push([toPath(s.map(x => x.pts)), LEGS[n % 2]]); keys.add(l.t.p[l.i]).add(l.t.p[l.j]);
  });
  for (const s of st) s.key = keys.has(s.i); if (!r.segs.length) r.segs = [...keys].filter(i => i != null).map(i => ({ pts: [[st[i].x, st[i].y]] }));
  const line = r.segs.length ? [...r.stops].join() : ''; if (line !== r.line) { r.line = line; if (r.segs.length) fit() } touch();
}
/** Where the traveller is now: on a train, waiting at a station, or null before and after the trip. */
function traveller() {
  const j = route.j; if (!j || !plan.open) return null; const now = time + shift(j); if (now < j.dep - 900 || now > j.arr + 300) return null;
  for (const l of j.legs) { const s = now - l.off; if (s < l.t.dep[l.i]) { const q = st[l.t.p[l.i]]; return [q.x, q.y] } if (s < l.t.arr[l.j]) return locate(l.t, s).pos }
  return [st[plan.to].x, st[plan.to].y];
}
function drawTraveller(g) {
  const q = route.plan && traveller(); if (!q) return; const x = sx(q[0]), y = sy(q[1]) - 13;
  g.beginPath(); g.moveTo(x, y + 9); g.lineTo(x - 6, y - 1); g.lineTo(x + 6, y - 1); g.closePath(); g.fillStyle = '#fff'; g.fill();
  box(g, x - 19, y - 21, 38, 21, 10.5); g.fill(); g.fillStyle = '#131314'; g.font = '650 13px -apple-system,system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('You', x, y - 10);
}

// ---- panel ----
const long = s => { const m = Math.round(s / 60); return m < 60 ? m + ' min' : `${m / 60 | 0} h ${m % 60} min` };
const changes = n => n === 1 ? 'direct' : n === 2 ? '1 change' : n - 1 + ' changes';
const plain = s => s.toLowerCase().replace(/[^a-z0-9א-ת ]/g, '').replace(/\s+/g, ' ').trim();
/** Stations matching what was typed or dictated, in either language, likeliest first. */
function findStations(q) {
  q = plain(q); const score = s => {
    const fav = plan.fav.indexOf(s.i), pop = (fav >= 0 ? 20 - fav : 0) + s.rank / 1e4; if (!q) return pop + 1;
    let top = 0; for (const n of [0, 1]) { const w = plain(D.stations[s.i][n]); top = Math.max(top, w === q ? 300 : w.startsWith(q) ? 200 : (' ' + w).includes(' ' + q) ? 200 : w.replace(/ /g, '').includes(q.replace(/ /g, '')) ? 100 : 0) }
    return top && top + pop;
  };
  return st.map(s => [score(s), s.i]).filter(x => x[0]).sort((a, b) => b[0] - a[0] || nm(a[1]).localeCompare(nm(b[1]))).map(x => x[1]);
}
/** "from Netivot to Jerusalem" / "מנתיבות לירושלים" in one go. */
function findPair(q) {
  const m = /^\s*(?:from\s+|מ)?(.+?)\s+(?:to\s+|אל\s+|ל)(.+)$/i.exec(q); if (!m) return null;
  const a = findStations(m[1])[0], b = findStations(m[2])[0]; return a != null && b != null && a !== b && plain(m[2]) ? [a, b] : null;
}
function pickHTML() {
  const pair = findPair(plan.text), l = findStations(plan.text).filter(i => i !== plan[plan.pick === 'from' ? 'to' : 'from']);
  return (plan.from != null && plan.to != null ? '<button class="back" data-plan="cancel">‹ Back</button>' : '') + `<h2>${plan.pick === 'from' ? 'Leaving from' : 'Going to'}</h2>` + (pair ? `<button class="row" data-pair="${pair}"><b>${fromTo(...pair)}</b></button>` : '') +
    (l.map(i => `<button class="row pick" data-s="${i}"><b>${esc(nm(i))}</b><span>${esc(D.stations[i][lang === 'he' ? 1 : 0])}</span></button>`).join('') || (pair ? '' : '<p>No station with that name.</p>'));
}
function planHTML() {
  if (plan.pick) return pickHTML();
  if (plan.from == null || plan.to == null) { show(null); return '<p>Choose where you leave from and where you are going. You can also type or dictate both at once, like “Netivot to Jerusalem”.</p>' }
  if (plan.open) return journeyHTML(route.j);
  const key = [plan.from, plan.to, day, Math.floor(time / 60)].join();
  if (key !== plan.key) { plan.key = key; plan.list = journeys(plan.from, plan.to) } show(plan.list[0] || null);
  return `<h2>${fromTo(plan.from, plan.to)}</h2>` + (plan.list.map((j, n) => {
    const l = j.legs[0], via = j.legs.slice(1).map(x => esc(nm(x.t.p[x.i])));
    return `<button class="row wrap" style="--c:var(--y)" data-j="${n}"><b>${hm(j.dep)} – ${hm(j.arr)}</b><span>${facts(long(j.arr - j.dep), l.t.num && 'train ' + l.t.num, platform(l.t, l.t.p[l.i], l.off), via.length ? '' : 'direct')}${via.length ? '<br>Change at ' + via.join(', then ') : ''}</span><em>${inMin(j.dep - time)}</em></button>`;
  }).join('') || '<p>No trains in the next day.</p>') + (plan.list.length ? '<p>Tap a trip to see each train and watch it on the map. To leave at another time, change the time or the weekday.</p>' : '');
}
function journeyHTML(j) {
  const now = time + shift(j), off = l => l.off - shift(j); let where = now < j.dep ? 'Leaves ' + inMin(j.dep - now) : 'You have arrived';
  j.legs.forEach((l, n) => {
    const s = now - l.off; if (s >= l.t.dep[l.i] && s < l.t.arr[l.j]) where = `On the ${['first', 'second', 'third', 'fourth'][n]} train, get off ${inMin(l.t.arr[l.j] - s)}`;
    else if (n && s < l.t.dep[l.i] && now >= j.legs[n - 1].t.arr[j.legs[n - 1].j] + j.legs[n - 1].off) where = `Changing trains, next one leaves ${inMin(l.t.dep[l.i] - s)}`;
  });
  const stop = (v, l, i, c) => { const p = platform(l.t, l.t.p[i], off(l)); return `<div class="stop key"><span>${hm(v)}</span><i></i><span>${esc(nm(l.t.p[i]))}<small>${p || 'check platform'}</small></span></div>` };
  return `<button class="back" data-plan="list">‹ Other trips</button> <button class="back go" data-plan="play">${plan.playing && playing ? 'Stop' : 'Play this trip'}</button><h2>${fromTo(plan.from, plan.to)}</h2><p>${facts(`${hm(j.dep)} – ${hm(j.arr)}`, long(j.arr - j.dep), changes(j.legs.length))}<br>${where}</p>` +
    j.legs.map((l, n) => {
      const c = LEGS[n % 2], d = l.t.dep[l.i] + l.off, r = l.t.arr[l.j] + l.off, k = l.j - l.i, prev = j.legs[n - 1], w = prev && d - prev.t.arr[prev.j] - prev.off;
      return (prev ? `<p class="change">Change trains here: ${long(w)}${w < 360 ? ', so be quick' : ''}</p>` : '') + `<div class="leg" style="--c:var(--${c})">${stop(d, l, l.i)}<button class="ride" data-t="${l.t.id}" data-o="${off(l)}"><b>${l.t.num ? 'Train ' + l.t.num : 'Train'} to ${esc(nm(l.t.p[l.t.n - 1]))}</b><small>${long(r - d)}, ${k === 1 ? 'no stops between' : k === 2 ? '1 stop between' : k - 1 + ' stops between'} ›</small></button>${stop(r, l, l.j)}</div>`;
    }).join('');
}
/** Handles taps in the list that belong to the planner. */
function planTap(b) {
  const d = b.dataset;
  if (d.s != null) { plan[plan.pick] = +d.s; const other = plan.pick === 'from' ? 'to' : 'from'; if (plan[other] === +d.s) plan[other] = null; const next = plan[other] == null ? other : null; choose(next) }
  else if (d.pair) { [plan.from, plan.to] = d.pair.split(',').map(Number); choose(null) }
  else if (d.j != null) { show(plan.list[d.j]); plan.open = true; $('list').scrollTop = 0; panel(); dirty = true }
  else if (d.here) { const i = selStation; openPlan(); plan[d.here] = i; const other = d.here === 'from' ? 'to' : 'from'; if (plan[other] === i) plan[other] = null; choose(plan[other] == null ? other : null) }
  else if (d.plan === 'cancel') choose(null);
  else if (d.plan === 'list') { plan.open = plan.playing = false; plan.key = ''; $('list').scrollTop = 0; sync() }
  else if (d.plan === 'play') {
    if (plan.playing && playing) playing = plan.playing = false;
    else { const j = route.j, t = j.dep - 120; day = wrap(j.day + Math.floor(t / DAY)); time = ((t % DAY) + DAY) % DAY; live = false; playing = plan.playing = true; follow = false; if (speed < 30 || speed > 60) speed = 60; fit() }
    sync();
  } else return false;
  return true;
}
function planTick() {                     // stop the replay on arrival
  if (!plan.playing) return; if (!playing || !route.j) { plan.playing = false; return }
  if (time + shift(route.j) > route.j.arr + 60) { playing = plan.playing = false; sync() }
}
/** Ends typing; opens the other field when it is still empty. */
function choose(next) {
  plan.pick = null; plan.text = ''; plan.open = plan.playing = false; plan.key = ''; sel = selStation = null; $('list').scrollTop = 0;
  const name = i => i == null ? '' : D.stations[i][0]; store.set('plan', name(plan.from) + '|' + name(plan.to));
  document.activeElement?.blur(); plan.pick = next; sync();
}
function openPlan() {
  if (!plan.on) { plan.on = true; plan.last = route; plan.route = { id: 'plan', plan: true, from: -1, stops: new Set(), segs: [], paths: [] }; route = plan.route }
  sel = selStation = null; follow = false; plan.open = false; plan.key = '';
}
function closePlan() { plan.on = plan.open = plan.playing = false; plan.pick = null; setRoute(plan.last); sel = selStation = null; fit(); sync() }
function planSync() {
  $('planbox').hidden = !plan.on; $('routes').hidden = plan.on; if (plan.on) $('dirs').hidden = true;
  $('planbtn').textContent = plan.on ? 'Close' : 'Plan a trip'; $('planbtn').setAttribute('aria-pressed', plan.on);
  for (const k of ['from', 'to']) { const e = $(k); e.parentNode.classList.toggle('now', plan.pick === k); if (document.activeElement !== e) e.value = plan.pick === k || plan[k] == null ? '' : nm(plan[k]); e.dir = 'auto' }
}
function planInit(fav) {
  const vv = window.visualViewport; vv?.addEventListener('resize', () => document.body.style.setProperty('--keys', Math.max(0, innerHeight - vv.height) + 'px'));
  plan.fav = fav; const at = n => { const i = D.stations.findIndex(s => s[0] === n); return i < 0 ? null : i };
  [plan.from, plan.to] = (store.get('plan') || '|').split('|').map(at); if (plan.from == null && plan.to == null) plan.from = fav[0];
  $('planbtn').onclick = () => { if (plan.on) closePlan(); else { openPlan(); $('list').scrollTop = 0; if (plan.from == null || plan.to == null) plan.pick = plan.from == null ? 'from' : 'to'; sync() } };
  $('swap').onclick = () => { [plan.from, plan.to] = [plan.to, plan.from]; choose(null) };
  for (const k of ['from', 'to']) {
    const e = $(k);
    e.onfocus = () => { plan.pick = k; plan.text = ''; e.value = ''; sel = selStation = null; document.body.classList.add('typing'); $('list').scrollTop = 0; planSync(); panel() };
    e.oninput = () => { plan.text = e.value; $('list').scrollTop = 0; panel() };
e.onblur = () => document.body.classList.remove('typing');
    e.onkeydown = ev => { if (ev.key === 'Enter') { const b = $('list').querySelector('.row'); if (b) planTap(b) } else if (ev.key === 'Escape') choose(null) };
  }
}
