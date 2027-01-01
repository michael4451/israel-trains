'use strict';
const $ = id => document.getElementById(id);
const DAY = 86400, SPEEDS = [1, 10, 30, 60, 300];
const store = { get(k) { try { return localStorage.getItem(k) } catch { return null } }, set(k, v) { try { localStorage.setItem(k, v) } catch {} } };
let D, st, segs = new Map(), trips, routes, route, lang = store.get('lang') || 'en';
let dir = +store.get('dir') || 0;      // 0 = both ways, 1 = route's from→to, -1 = back
let autoFit = true, live = true, playing = false, speed = +store.get('speed') || 60;
let day, time;              // viewed weekday (0 = Sunday) and seconds since its midnight
let sel = null, selStation = null, dayCache = {};

// ---- time (always Israel time, whatever the iPad's own time zone is) ----
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
function israelNow() {
  const p = {}, n = new Date(); for (const x of fmt.formatToParts(n)) p[x.type] = x.value;
  return [new Date(`${p.year}-${p.month}-${p.day}T00:00:00Z`).getUTCDay(), +p.hour * 3600 + +p.minute * 60 + +p.second + n.getMilliseconds() / 1000];
}
const hm = t => { t = Math.floor(((t % DAY) + DAY) % DAY / 60); return String(t / 60 | 0).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0') };
const nm = i => D.stations[i][lang === 'he' ? 0 : 1];
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// The timetable is a regular week: each weekday is taken from its last date in the saved feed.
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const wrap = d => (d + 7) % 7;
function tripsOn(d) {
  d = wrap(d); if (dayCache[d]) return dayCache[d];
  const last = D.days - 1, i = last - wrap(new Date(Date.parse(D.start + 'T00:00:00Z') + last * 864e5).getUTCDay() - d);
  return dayCache[d] = trips.filter(t => D.cals[t.cal][i] === '1');
}
/** Trains around the viewed time, with their clock offset. Yesterday's list covers trains running past midnight. */
function around() {
  const n = day, out = [];
  for (const t of tripsOn(n - 1)) if (t.end >= DAY) out.push([t, -DAY]);
  for (const t of tripsOn(n)) out.push([t, 0]);
  return out;
}

// ---- geometry ----
const X0 = 34.9, KX = Math.cos(31.8 * Math.PI / 180);
const px = lon => (lon - X0) * KX * 100, py = lat => (31.8 - lat) * 100;   // 1 unit ≈ 1.11 km
function dec(a) { const o = []; let x = 0, y = 0; for (let i = 0; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; o.push([px(x / 1e5), py(y / 1e5)]) } return o }
function toPath(list, close) { const p = new Path2D(); for (const l of list) { l.forEach((q, i) => i ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1])); if (close) p.closePath() } return p }
function mkSeg(pts) { const c = [0]; for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])); return { pts, c, len: c[c.length - 1] } }
function along(s, f) {
  const d = f * s.len; let lo = 0, hi = s.pts.length - 1;
  while (hi - lo > 1) { const m = lo + hi >> 1; s.c[m] <= d ? lo = m : hi = m }
  const a = s.pts[lo], b = s.pts[hi], k = s.c[hi] > s.c[lo] ? (d - s.c[lo]) / (s.c[hi] - s.c[lo]) : 0;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, Math.atan2(b[1] - a[1], b[0] - a[0])];
}
/** Share of the distance covered after dt of T seconds: up to a minute speeding up, same slowing down. */
function ease(dt, T) {
  const r = Math.min(60, T / 3), v = 1 / (T - r);
  if (dt < r) return v * dt * dt / (2 * r);
  if (dt > T - r) return 1 - v * (T - dt) ** 2 / (2 * r);
  return v * (dt - r / 2);
}
function locate(t, s) {           // s = seconds on the trip's own clock
  if (s < t.dep[0] || s > t.end) return null;
  let i = 0; while (i < t.n - 1 && s >= t.arr[i + 1]) i++;
  if (s <= t.dep[i] || i === t.n - 1) {
    const g = i < t.n - 1 ? segs.get(t.p[i] + '-' + t.p[i + 1]) : segs.get(t.p[i - 1] + '-' + t.p[i]);
    const f = i < t.n - 1 ? 0 : 1; return { i: i < t.n - 1 ? i : i - 1, stop: t.p[i], stopped: true, seg: g, d: f * g.len, pos: along(g, f) };
  }
  const g = segs.get(t.p[i] + '-' + t.p[i + 1]), f = ease(s - t.dep[i], t.arr[i + 1] - t.dep[i] || 1); return { i, stopped: false, seg: g, d: f * g.len, pos: along(g, f) };
}

// ---- view ----
const C = { land: '#31384d', sea: '#0e1c36', lake: '#000d2a', wood: '#0d3847', park: '#0d4956', reserve: '#22404f', town: '#162640', edge: '#0d1626',
  road: ['#476889', '#3b556f', '#33475f', '#2c3c55'], rail: '#8390b5', text: '#eef1f7', dim: '#b6bfd2', a: '#ff4f4a', b: '#3f9bff', y: '#ffd43b', v: '#e879f9', other: '#c9d2e6' };
const cv = $('map'), cx = cv.getContext('2d'), base = document.createElement('canvas'), bx = base.getContext('2d');
const PAD = 1.3;                         // the background is painted larger than the screen, so small pans only move it
let W = 0, H = 0, dpr = 1, view = { x: 0, y: 0, k: 6 }, bv = null, baseDirty = true, dirty = true, movedAt = 0, P = {}, hits = [], M = null;
const sx = x => (x - view.x) * view.k + W / 2, sy = y => (y - view.y) * view.k + H / 2;
function touch() { baseDirty = dirty = true }
function nudge() { dirty = true; movedAt = performance.now() }          // moved by hand: repaint the background once it settles
function clampView() { view.k = Math.max(3.2, Math.min(1400, view.k)); view.x = Math.max(px(34.1), Math.min(px(35.8), view.x)); view.y = Math.max(py(33.4), Math.min(py(29.4), view.y)) }
function resize() {
  const r = cv.getBoundingClientRect(); W = r.width; H = r.height; dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = W * dpr; cv.height = H * dpr; base.width = Math.ceil(W * PAD * dpr); base.height = Math.ceil(H * PAD * dpr);
  if (autoFit && route) fit(); touch();
}
function fit() {
  autoFit = true; let pts;
  if (route.from == null) pts = st.map(s => [s.x, s.y]); else { pts = []; for (const s of route.segs) pts.push(...s.pts) }
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), a = Math.min(...xs), b = Math.max(...xs), c = Math.min(...ys), d = Math.max(...ys);
  view = { x: (a + b) / 2, y: (c + d) / 2, k: pts.length < 2 ? 40 : Math.min((W - 130) / (b - a || 1), (H - 100) / (d - c || 1)) }; clampView(); touch();
}
// red and blue are the two main routes; the chosen smaller route is yellow
const tint = t => route.plan ? LEGS[legOf(t) % 2] || (t.routes.has('a') ? 'a' : t.routes.has('b') ? 'b' : 'other') : route.small && t.routes.has(route.id) ? 'y' : t.routes.has('a') ? 'a' : t.routes.has('b') ? 'b' : 'other';
const color = t => C[tint(t)], colorVar = t => `var(--${tint(t)})`;
function setRoute(r) { route = r; for (const s of st) s.key = s.main || s.i === r.from || s.i === r.to }
const inRoute = t => route.plan ? legOf(t) >= 0 : route.from == null || (t.routes.has(route.id) && (!dir || t.way[route.id] === dir));

/** Groups shapes into 15-unit squares, so only what is on screen gets painted. */
function tiles(shapes, close, unit = 1e4) {
  const cells = new Map();
  for (const rings of shapes) {
    let a = 1e9, b = -1e9, c = 1e9, d = -1e9; const ps = rings.map(r => { const o = []; let x = 0, y = 0; for (let i = 0; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; o.push(px(x / unit), py(y / unit)) } return o });
    for (let i = 0; i < ps[0].length; i += 2) { const x = ps[0][i], y = ps[0][i + 1]; if (x < a) a = x; if (x > b) b = x; if (y < c) c = y; if (y > d) d = y }
    const key = Math.floor(a / 15) + ',' + Math.floor(c / 15); let t = cells.get(key); if (!t) cells.set(key, t = { p: new Path2D(), a, b, c, d });
    t.a = Math.min(t.a, a); t.b = Math.max(t.b, b); t.c = Math.min(t.c, c); t.d = Math.max(t.d, d);
    for (const q of ps) { t.p.moveTo(q[0], q[1]); for (let i = 2; i < q.length; i += 2) t.p.lineTo(q[i], q[i + 1]); if (close) t.p.closePath() }
  }
  return [...cells.values()];
}
function box(g, x, y, w, h, r) { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h) }

function drawBase() {
  baseDirty = false; bv = { ...view }; const g = bx, k = view.k, w = W * PAD, h = H * PAD;
  const X = x => (x - bv.x) * k + w / 2, Y = y => (y - bv.y) * k + h / 2;
  const x0 = bv.x - w / 2 / k, x1 = bv.x + w / 2 / k, y0 = bv.y - h / 2 / k, y1 = bv.y + h / 2 / k;
  const seen = l => l.filter(t => t.b > x0 && t.a < x1 && t.d > y0 && t.c < y1);
  const world = () => g.setTransform(dpr * k, 0, 0, dpr * k, dpr * (w / 2 - bv.x * k), dpr * (h / 2 - bv.y * k));
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = C.land; g.fillRect(0, 0, w, h); world(); g.lineJoin = g.lineCap = 'round';
  if (M) {
    const fill = (l, c) => { g.fillStyle = c; for (const t of seen(l)) g.fill(t.p, 'evenodd') };
    fill(M.reserves, C.reserve); fill(M.woods, C.wood); fill(M.towns, C.town); if (k > 14) fill(M.parks, C.park); fill(M.sea, C.sea); fill(M.lakes, C.lake);
    const min = [0, 9, 20, 75], wide = [Math.min(7, 1.1 + k / 55), Math.min(5, .8 + k / 75), Math.min(4, .7 + k / 110), Math.min(3.2, .5 + k / 190)];
    for (let i = 3; i >= 0; i--) if (k >= min[i]) {
      const l = seen(M.roads[i]);
      if (k > 45 && i < 3) { g.strokeStyle = C.edge; g.lineWidth = (wide[i] + 1.6) / k; for (const t of l) g.stroke(t.p) }
      g.strokeStyle = C.road[i]; g.lineWidth = wide[i] / k; for (const t of l) g.stroke(t.p);
    }
  }
  // the road data stops in Jordan: fade it out instead of cutting it off
  const f0 = px(35.72), f1 = px(35.94), fade = g.createLinearGradient(f0, 0, f1, 0); fade.addColorStop(0, C.land + '00'); fade.addColorStop(1, C.land);
  g.fillStyle = fade; g.fillRect(f0, y0, f1 - f0, y1 - y0); g.fillStyle = C.land; if (x1 > f1) g.fillRect(f1 - .01, y0, x1 - f1 + 1, y1 - y0);
  // railway: a thin line with sleepers, like the one on a road map
  g.strokeStyle = C.rail; g.lineWidth = 1.3 / k; for (const t of seen(P.tracks)) g.stroke(t.p);
  if (k > 24) { g.lineCap = 'butt'; g.setLineDash([1.3 / k, 9 / k]); g.lineWidth = 5.5 / k; for (const t of seen(P.tracks)) g.stroke(t.p); g.setLineDash([]); g.lineCap = 'round' }
  for (const r of routes) if (r.path && (route.from == null ? !r.small : r === route)) {
    g.strokeStyle = C.edge; g.globalAlpha = .55; g.lineWidth = 6.5 / k; g.stroke(r.path); g.strokeStyle = C[r.small ? 'y' : r.id]; g.globalAlpha = .6; g.lineWidth = 3.2 / k; g.stroke(r.path); g.globalAlpha = 1;
  }
  for (const [p, c] of route.paths || []) { g.strokeStyle = C.edge; g.globalAlpha = .7; g.lineWidth = 8 / k; g.stroke(p); g.strokeStyle = C[c]; g.globalAlpha = .85; g.lineWidth = 4.5 / k; g.stroke(p); g.globalAlpha = 1 }
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.textBaseline = 'middle'; g.textAlign = 'left'; g.direction = 'ltr';
  const boxes = [], free = b => b[0] > 2 && b[2] < w - 2 && !boxes.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
  const write = (s, x, y, c) => { g.lineWidth = 3.5; g.strokeStyle = C.edge; g.strokeText(s, x, y); g.fillStyle = c; g.fillText(s, x, y) };
  const on = route.stops, pr = s => (s.key ? 2 : 0) + (on.has(s.i) ? 1 : 0), near = [];
  for (const s of [...st].sort((a, b) => pr(b) - pr(a) || b.rank - a.rank)) {
    const x = X(s.x), y = Y(s.y); if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
    const q = s.key ? 9 : k > 24 ? 7 : 3.5; near.push([x, y, s, q]); boxes.push([x - q, y - q, x + q, y + q]);
  }
  const mx = (w - W) / 2;
  for (const [x, y, s, r] of near) {
    const name = nm(s.i), h2 = s.key ? 18 : 15; g.font = `${s.key ? 650 : 500} ${s.key ? 15.5 : 12.5}px -apple-system,system-ui,sans-serif`; const tw = g.measureText(name).width;
    for (const [a, b] of [[x + r + 5, y - h2 / 2], [x - r - 5 - tw, y - h2 / 2], [x - tw / 2, y - r - h2 - 2], [x - tw / 2, y + r + 3]]) {
      const q = [a - 2, b, a + tw + 2, b + h2]; if (!free(q) || (x > mx && x < w - mx && (q[0] < mx || q[2] > w - mx))) continue;   // keep it on screen
      boxes.push(q); write(name, a, b + h2 / 2, s.key || on.has(s.i) ? '#fff' : C.dim); break;
    }
  }
  if (M) for (const p of M.places) {
    if (k < [90, 62, 30, 16, 9, 0][p[4]]) continue; const x = X(p[2]), y = Y(p[3]); if (x < 0 || y < 0 || x > w || y > h) continue;
    const big = p[4] > 2, name = p[lang === 'he' ? 0 : 1]; g.font = `500 ${big ? 15 : 13}px -apple-system,system-ui,sans-serif`;
    const tw = g.measureText(name).width, q = [x - tw / 2 - 4, y - 10, x + tw / 2 + 4, y + 10]; if (!free(q)) continue; boxes.push(q);
    g.globalAlpha = k < 14 ? .6 : .88; write(name, x - tw / 2, y, C.text); g.globalAlpha = 1;
  }
  for (const [x, y, s, r] of near) {
    if (r < 5) { g.beginPath(); g.arc(x, y, 2.8, 0, 7); g.fillStyle = C.text; g.fill(); g.lineWidth = 1.5; g.strokeStyle = C.edge; g.stroke(); continue }
    // small station badge: a train front on a light tile
    box(g, x - r, y - r, 2 * r, 2 * r, r * .5); g.fillStyle = s.key ? '#fff' : '#c4cad8'; g.fill(); g.lineWidth = 1.6; g.strokeStyle = C.edge; g.stroke();
    const u = r / 9; g.fillStyle = '#26324a'; box(g, x - 4.5 * u, y - 5.5 * u, 9 * u, 9.5 * u, 2.2 * u); g.fill();
    g.fillStyle = s.key ? '#fff' : '#c4cad8'; g.fillRect(x - 3 * u, y - 3.6 * u, 6 * u, 3.2 * u); g.fillRect(x - 3 * u, y + 1 * u, 1.6 * u, 1.6 * u); g.fillRect(x + 1.4 * u, y + 1 * u, 1.6 * u, 1.6 * u);
    g.lineWidth = 1.3 * u; g.strokeStyle = '#26324a'; g.beginPath(); g.moveTo(x - 2.6 * u, y + 4.6 * u); g.lineTo(x - 4 * u, y + 6.4 * u); g.moveTo(x + 2.6 * u, y + 4.6 * u); g.lineTo(x + 4 * u, y + 6.4 * u); g.stroke();
  }
}

/** A point on the train's route, d units from the start of its current stretch; d may reach into the stretch before or after. */
function onRoute(t, l, d) {
  const s = l.seg, part = (q, e) => { const p = along(q, Math.max(0, Math.min(1, e / (q.len || 1)))); return p };
  if (d < 0) { const q = l.i > 0 && segs.get(t.p[l.i - 1] + '-' + t.p[l.i]); if (q && l.seg !== q && q.len > -d) return part(q, q.len + d); const p = part(s, 0); return [p[0] + Math.cos(p[2]) * d, p[1] + Math.sin(p[2]) * d] }
  if (d > s.len) { const q = l.i < t.n - 2 && segs.get(t.p[l.i + 1] + '-' + t.p[l.i + 2]), e = d - s.len; if (q && q.len > e) return part(q, e); const p = part(s, 1); return [p[0] + Math.cos(p[2]) * e, p[1] + Math.sin(p[2]) * e] }
  return part(s, d);
}
/** Carriages that follow the bends of the track, led by a streamlined nose. Zoomed out, a train is one smooth capsule. */
function drawTrain(g, t, l, s, c, me) {
  const k = view.k, wd = 7 * s, far = s < .8, len = far ? 25 * s : Math.max(38 * s, Math.min(150, .2 * k)), n = far ? 1 : Math.max(3, Math.min(6, Math.round(len / (14 * s)))), cl = len / n, pts = [];
  for (let i = 0; i <= n; i++) { const p = onRoute(t, l, l.d + (len / 2 - i * cl) / k); pts.push([sx(p[0]), sy(p[1])]) }
  // each direction keeps to its own side of the line, so trains that meet stay visible
  const cars = []; for (let i = 0; i < n; i++) { const a = pts[i], b = pts[i + 1], r = far ? l.pos[2] : Math.atan2(a[1] - b[1], a[0] - b[0]); cars.push([(a[0] + b[0]) / 2 + Math.sin(r) * 4.4 * s, (a[1] + b[1]) / 2 - Math.cos(r) * 4.4 * s, r]) }
  const L = cl - (far ? 0 : 1.1 * s), x0 = -L / 2, x1 = L / 2, h = wd / 2;
  const shape = (i, o) => {
    const a = x0 - o, b = x1 + o, q = h + o, r = (i === n - 1 ? 2.6 : 1.3) * s + o * .6; g.beginPath(); g.moveTo(a + r, -q);
    if (i === 0) { const e = b - wd * .95; g.lineTo(e, -q); g.bezierCurveTo(e + wd * .55, -q, b, -q * .62, b, 0); g.bezierCurveTo(b, q * .62, e + wd * .55, q, e, q) }
    else { const f = 1.3 * s + o * .6; g.lineTo(b - f, -q); g.quadraticCurveTo(b, -q, b, -q + f); g.lineTo(b, q - f); g.quadraticCurveTo(b, q, b - f, q) }
    g.lineTo(a + r, q); g.quadraticCurveTo(a, q, a, q - r); g.lineTo(a, -q + r); g.quadraticCurveTo(a, -q, a + r, -q); g.closePath();
  };
  const each = f => cars.forEach((q, i) => { g.save(); g.translate(q[0], q[1]); g.rotate(q[2]); f(i); g.restore() });
  if (me) { g.fillStyle = '#fff'; each(i => { shape(i, 3.2 * s); g.fill() }) }
  g.fillStyle = C.edge; each(i => { shape(i, far ? 1.3 : 1.5 * s); g.fill() });
  each(i => {
    shape(i, 0); g.fillStyle = c; g.fill(); if (far) return;
    const e = i ? x1 - 1.6 * s : x1 - wd * 1.05;
    g.fillStyle = 'rgba(255,255,255,.5)'; box(g, x0 + 1.6 * s, -h * .36, e - x0 - 1.6 * s, h * .72, h * .36); g.fill();                     // roof
    g.fillStyle = 'rgba(13,22,38,.55)'; for (const y of [-h * .82, h * .6]) g.fillRect(x0 + 1.8 * s, y, e - x0 - 2 * s, h * .22);             // window bands
    if (i === 0) { const w = x1 - wd * .62; g.fillStyle = C.edge; g.beginPath(); g.moveTo(w, -h * .66); g.quadraticCurveTo(w + wd * .36, -h * .5, w + wd * .36, 0); g.quadraticCurveTo(w + wd * .36, h * .5, w, h * .66); g.quadraticCurveTo(w + wd * .13, 0, w, -h * .66); g.fill() }   // windscreen
  });
  return cars[n >> 1];
}
function draw() {
  dirty = false; const act = [], now = performance.now();
  for (const [t, off] of around()) { const l = locate(t, time - off); if (l) act.push([t, l, off]) }
  if (sel && follow) { const l = locate(sel.t, time - sel.off); if (l) { autoFit = false; view.x = l.pos[0]; view.y = l.pos[1]; clampView() } }
  if (bv) {
    const dx = Math.abs(view.x - bv.x) * view.k / W, dy = Math.abs(view.y - bv.y) * view.k / H, lim = (PAD - 1) / 2, z = view.k / bv.k;
    if (dx > lim || dy > lim || z > 1.9 || z < .8) baseDirty = true;                        // ran out of painted background
    else if ((z !== 1 || dx > lim * .5 || dy > lim * .5) && now - movedAt > 130) baseDirty = true;
    else if (z !== 1) dirty = true;
  }
  if (baseDirty || !bv) drawBase();
  const z = view.k / bv.k, w = W * PAD * z, h = H * PAD * z; cx.setTransform(dpr, 0, 0, dpr, 0, 0); cx.fillStyle = C.land; cx.fillRect(0, 0, W, H);
  cx.drawImage(base, Math.round((W / 2 + (bv.x - view.x) * view.k - w / 2) * dpr) / dpr, Math.round((H / 2 + (bv.y - view.y) * view.k - h / 2) * dpr) / dpr, w, h);
  hits = []; const me = a => sel && sel.t === a[0] && sel.off === a[2], zs = Math.max(.52, Math.min(1.8, .45 + view.k / 90));
  act.sort((a, b) => me(a) - me(b) || inRoute(a[0]) - inRoute(b[0]) || (tint(b[0]) === 'other') - (tint(a[0]) === 'other'));
  for (const a of act) {
    const [t, l, off] = a, x = sx(l.pos[0]), y = sy(l.pos[1]), on = inRoute(t); if (x < -70 || y < -70 || x > W + 70 || y > H + 70) continue;
    cx.globalAlpha = on ? 1 : .5; const c = drawTrain(cx, t, l, zs * (me(a) ? 1.25 : on ? (tint(t) !== 'other' ? 1.12 : 1) : .8), color(t), me(a)); cx.globalAlpha = 1; hits.push([c[0], c[1], t, off, on]);
  }
  drawTraveller(cx);
}

// ---- panel ----
let shownHour = -1, lastPanel = '', follow = false;
function setHTML(h) { if (h === lastPanel) return; lastPanel = h; $('list').innerHTML = h }
function panel() {
  $('clock').innerHTML = hm(time) + `<small>:${String(Math.floor(time) % 60).padStart(2, '0')}</small>`;
  $('when').textContent = DAYS[day] + (live ? ', now' : '');
  if (!dragging) $('slider').value = time;
  if (document.activeElement !== $('time')) $('time').value = hm(time);
  const hr = Math.floor(time / 3600); if (hr !== shownHour) { shownHour = hr; [...$('hours').children].forEach((e, i) => e.classList.toggle('on', i === hr)) }
  document.querySelectorAll('#days button').forEach((b, i) => b.setAttribute('aria-pressed', i === day));
  setHTML(sel ? tripHTML() : selStation != null ? stationHTML() : plan.on ? planHTML() : listHTML());
}
const fromTo = (a, b) => lang === 'he' ? `<bdi dir="rtl">${esc(nm(a))} ← ${esc(nm(b))}</bdi>` : `${esc(nm(a))} to ${esc(nm(b))}`;
const inMin = s => { const m = Math.floor(s / 60); return m < 1 ? 'now' : m < 60 ? `in ${m} min` : `in ${m / 60 | 0} h ${m % 60} min` };
const platNo = (t, s, off) => t.by?.[wrap(day + off / DAY)]?.[s] || t.plat[s];          // some platforms differ per weekday
const platform = (t, s, off) => { const p = platNo(t, s, off); return p ? 'platform ' + p : '' };
const facts = (...a) => a.filter(Boolean).join(' · ');
const row = (t, off, main, sub, tag, gone) => `<button class="row${gone ? ' gone' : ''}" style="--c:${colorVar(t)}" data-t="${t.id}" data-o="${off}"><b>${main}</b><span>${sub}</span><em>${tag}</em></button>`;
/** Direct trains between two stations: [leaves, arrives, train, its offset]. */
function rides(all, a, b) {
  const out = []; for (const [t, off] of all) { const i = t.p.indexOf(a), j = t.p.indexOf(b); if (i >= 0 && j > i) out.push([t.dep[i] + off, t.arr[j] + off, t, off]) }
  return out;
}
const CHANGE = 240;                       // at least 4 minutes to change trains
let wholeDay = false;                     // list every train of the viewed day, not just the next ones
function dayHTML(a, b, title) {
  const l = rides(around(), a, b).filter(x => x[0] >= 0 && x[0] < DAY).sort((x, y) => x[0] - y[0]);
  return `<h2>${title}: ${l.length} trains on ${DAYS[day]}</h2>` + l.map(([d, r, t, off]) => row(t, off, `${hm(d)} – ${hm(r)}`, facts(Math.round((r - d) / 60) + ' min', t.num && 'train ' + t.num, platform(t, a, off)), d > time ? inMin(d - time) : r > time ? 'on the way' : 'left', r <= time)).join('');
}
function legHTML(a, b, title, count = 4) {
  if (wholeDay && route.from != null) return dayHTML(a, b, title);
  const rows = [], next = [];
  const all = around(); for (const t of tripsOn(day + 1)) all.push([t, DAY]);
  for (const [d, r, t, off] of rides(all, a, b)) {
    if (r <= time) continue; const going = d <= time;
    (going ? rows : next).push([d, row(t, off, `${hm(d)} – ${hm(r)}`, facts(Math.round((r - d) / 60) + ' min', t.num && 'train ' + t.num, platform(t, a, off)), going ? 'on the way' : inMin(d - time))]);
  }
  next.sort((x, y) => x[0] - y[0]); rows.sort((x, y) => x[0] - y[0]);
  return `<h2>${title}</h2>` + (rows.concat(next.slice(0, count)).map(x => x[1]).join('') || '<p>No trains in the next day.</p>');
}
function listHTML() {
  const legs = routes.filter(r => r.from != null && ((route.from == null ? !r.small : r === route)));
  const d = route.from == null ? 0 : dir, n = d ? 12 : 4;
  return (route.from == null ? '' : `<button class="back" data-whole>${wholeDay ? 'Show only the next trains' : 'Show the whole day'}</button>`) + legs.map(r => (d >= 0 ? legHTML(r.from, r.to, fromTo(r.from, r.to), n) : '') + (d <= 0 ? legHTML(r.to, r.from, fromTo(r.to, r.from), n) : '')).join('') +
    `<p>Positions are calculated from the timetable, so delays and holiday changes are not shown. Timetable: Ministry of Transport, regular week.${D.infoSeen ? ` Train numbers and platforms: rail.co.il, week of 3 January 2027. Platforms can change, so check the station sign.` : ''} Map: © OpenStreetMap contributors, Overture Maps Foundation.</p>`;
}
function stationHTML() {
  const i = selStation, rows = [], all = around(); for (const t of tripsOn(day + 1)) all.push([t, DAY]);
  for (const [t, off] of all) { const k = t.p.indexOf(i); if (k < 0 || k === t.n - 1) continue; const d = t.dep[k] + off; if (d >= time) rows.push([d, row(t, off, hm(d), facts('to ' + esc(nm(t.p[t.n - 1])), t.num && 'train ' + t.num, platform(t, i, off)), inMin(d - time))]) }
  rows.sort((a, b) => a[0] - b[0]);
  return `<button class="back" data-back>‹ Back</button><h2>Next from ${esc(nm(i))}</h2><button class="back" data-here="from">Trip from here</button> <button class="back" data-here="to">Trip to here</button>` + (rows.slice(0, 14).map(r => r[1]).join('') || '<p>No departures in the next day.</p>');
}
function tripHTML() {
  const { t, off } = sel, s = time - off, keys = new Set(st.filter(x => x.key).map(x => x.i));
  let where = 'Has arrived'; const l = locate(t, s);
  if (s < t.dep[0]) where = 'Leaves ' + inMin(t.dep[0] - s); else if (l) where = l.stopped ? `At ${esc(nm(l.stop))}` : `Next stop ${esc(nm(t.p[l.i + 1]))}, ${inMin(t.arr[l.i + 1] - s)}`;
  return `<button class="back" data-back>‹ Back</button> <button class="back" data-follow>${follow ? 'Stop following' : 'Follow on map'}</button><h2>${fromTo(t.p[0], t.p[t.n - 1])}</h2><p>${facts(t.num && 'Train ' + t.num, where)}</p><div style="--c:${colorVar(t)}">` +
    t.p.map((p, i) => `<div class="stop${s >= t.arr[i] ? ' past' : ''}${keys.has(p) ? ' key' : ''}"><span>${hm(i ? t.arr[i] : t.dep[0])}</span><i></i><span>${esc(nm(p))}${platNo(t, p, off) ? `<small>platform ${platNo(t, p, off)}</small>` : ''}</span></div>`).join('') + '</div>';
}
$('list').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || planTap(b)) return;
  if ('whole' in b.dataset) { wholeDay = !wholeDay; $('list').scrollTop = 0; panel(); if (wholeDay) { const r = $('list').querySelector('.row:not(.gone)'); if (r) $('list').scrollTop += r.getBoundingClientRect().top - $('list').getBoundingClientRect().top - 60 } return }
  if ('back' in b.dataset) { sel = selStation = null; follow = false }
  else if ('follow' in b.dataset) { follow = !follow; if (follow) view.k = Math.max(view.k, 40) }
  else { sel = { t: trips[b.dataset.t], off: +b.dataset.o }; follow = false; $('list').scrollTop = 0 }
  touch(); panel();
});

// ---- controls ----
function sync() {
  $('now').setAttribute('aria-pressed', live);
  $('play').innerHTML = playing ? '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z" fill="currentColor"/></svg>';
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play'); $('speed').textContent = speed + '×';
  document.querySelectorAll('#routes button').forEach((b, i) => b.setAttribute('aria-pressed', routes[i] === route));
  $('dirs').hidden = route.from == null;
  if (route.from != null && !route.plan) $('dirs').innerHTML = [[0, lang === 'he' ? 'שני הכיוונים' : 'Both ways'], [1, toward(route.to)], [-1, toward(route.from)]].map(([d, s]) => `<button data-w="${d}" aria-pressed="${d === dir}">${s}</button>`).join('');
  planSync(); $('lang').textContent = lang === 'he' ? 'EN' : 'עב'; dirty = true; panel();
}
// short names, so the buttons stay small
const SHORT = [[/נתיבות/, 'נתיבות', 'Netivot'], [/השלום/, 'השלום', 'HaShalom'], [/ירושלים/, 'ירושלים', 'Jerusalem'], [/באר שבע/, 'באר שבע', "Be'er Sheva"],
  [/מודיעין/, 'מודיעין', "Modi'in"], [/נתב/, 'נתב״ג', 'Airport'], [/תל אביב מרכז/, 'סבידור', 'Savidor']];
const short = i => SHORT.find(s => s[0].test(D.stations[i][0]))[lang === 'he' ? 1 : 2];
const city = i => /השלום/.test(D.stations[i][0]) ? (lang === 'he' ? 'תל אביב' : 'Tel Aviv') : short(i);
const toward = i => (lang === 'he' ? 'אל ' : 'To ') + short(i);
function renderRoutes() {
  $('routes').innerHTML = routes.map(r => r.small || r.from == null ? `<button class="sm" data-r="${r.id}"${lang === 'he' && r.from != null ? ' dir="rtl"' : ''}>${r.from == null ? 'All<br>trains' : `${r.id === 'sav' ? short(r.from) : city(r.from)} ⇄<br>${short(r.to)}`}</button>` : `<button data-r="${r.id}" style="--c:var(--${r.id})"><i></i>${(r.id === 'a' ? short(r.from) + ' ⇄ ' + esc(nm(r.to)) : esc(nm(r.from)) + ' ⇄ ' + short(r.to))}</button>`).join('');
}
function bind() {
  const S = $('slider');
  const setTime = t => { live = false; while (t >= DAY) { t -= DAY; day = wrap(day + 1) } while (t < 0) { t += DAY; day = wrap(day - 1) } time = t; sync() };
  $('hours').innerHTML = Array.from({ length: 24 }, (_, h) => `<span style="left:${h / 24 * 100}%">${h}</span>`).join('');
  $('hours').onclick = e => { const r = $('hours').getBoundingClientRect(); setTime(Math.max(0, Math.min(23, Math.round((e.clientX - r.left) / r.width * 24))) * 3600) };
  $('time').oninput = e => { const m = /^(\d\d):(\d\d)/.exec(e.target.value); if (m) setTime(m[1] * 3600 + m[2] * 60) };
  $('time').onchange = e => { if (!e.target.value) e.target.value = hm(time) };
  for (const [id, d] of [['minus', -1], ['plus', 1]]) {             // tap: one minute; hold: keeps going, then in steps of five
    const b = $(id); let timer, n; const stop = () => clearTimeout(timer);
    const step = () => { const m = Math.floor(time / 60), big = n > 10; setTime((big ? (Math.floor(m / 5) + d) * 5 : m + d) * 60); timer = setTimeout(step, n++ ? 110 : 450) };
    b.addEventListener('pointerdown', e => { b.setPointerCapture(e.pointerId); n = 0; step() });
    for (const e of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(e, stop);
    b.addEventListener('click', e => { if (!e.detail) setTime((Math.floor(time / 60) + d) * 60) });    // keyboard
    b.addEventListener('contextmenu', e => e.preventDefault());
  }
  $('now').onclick = () => { live = true; playing = false; [day, time] = israelNow(); sync() };
  $('play').onclick = () => { if (playing) playing = false; else { playing = true; live = false } sync() };
  $('speed').onclick = () => { speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; store.set('speed', speed); sync() };
  S.addEventListener('pointerdown', () => { dragging = true }); for (const e of ['pointerup', 'pointercancel', 'change']) S.addEventListener(e, () => { dragging = false });
  S.oninput = () => { live = false; time = +S.value; sync() };
  $('days').onclick = e => { const b = e.target.closest('button'); if (!b) return; live = false; day = +b.dataset.d; sel = null; plan.open = plan.playing = false; sync() };
  $('routes').onclick = e => { const b = e.target.closest('button'); if (!b) return; setRoute(routes.find(r => r.id === b.dataset.r)); store.set('route', route.id); sel = selStation = null; follow = false; fit(); sync() };
  $('dirs').onclick = e => { const b = e.target.closest('button'); if (!b) return; dir = +b.dataset.w; store.set('dir', dir); sel = selStation = null; follow = false; $('list').scrollTop = 0; sync() };
  $('fit').onclick = () => { follow = false; fit(); panel() };
  $('lang').onclick = () => { lang = lang === 'he' ? 'en' : 'he'; store.set('lang', lang); renderRoutes(); touch(); sync() };

  const pts = new Map(); let moved = 0;
  const mid = () => { const a = [...pts.values()]; return a.length > 1 ? [(a[0][0] + a[1][0]) / 2, (a[0][1] + a[1][1]) / 2, Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1])] : [a[0][0], a[0][1], 0] };
  const at = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] };
  const zoom = (x, y, f) => { const k = Math.max(3.2, Math.min(1400, view.k * f)); view.x += (x - W / 2) * (1 / view.k - 1 / k); view.y += (y - H / 2) * (1 / view.k - 1 / k); view.k = k; autoFit = false; clampView(); nudge() };
  cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, at(e)); moved = pts.size > 1 ? 99 : 0 });
  cv.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return; const a = mid(); pts.set(e.pointerId, at(e)); const b = mid();
    moved += Math.hypot(b[0] - a[0], b[1] - a[1]); if (moved < 6) return;
    follow = autoFit = false; nudge(); view.x -= (b[0] - a[0]) / view.k; view.y -= (b[1] - a[1]) / view.k; if (a[2] && b[2]) zoom(b[0], b[1], b[2] / a[2]); clampView();
  });
  const up = e => { const p = pts.get(e.pointerId); pts.delete(e.pointerId); if (e.type === 'pointerup' && p && moved < 6 && !pts.size) tap(p[0], p[1]) };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', e => { e.preventDefault(); const [x, y] = at(e); zoom(x, y, Math.exp(-e.deltaY * .002)) }, { passive: false });
  for (const g of ['gesturestart', 'dblclick']) document.addEventListener(g, e => e.preventDefault());
  addEventListener('resize', resize); new ResizeObserver(resize).observe(cv);
}
let dragging = false;
function tap(x, y) {
  let best = 26, hit = null;
  for (const h of hits) { const d = Math.hypot(h[0] - x, h[1] - y) + (h[4] ? 0 : 10); if (d < best) { best = d; hit = { t: h[2], off: h[3] } } }
  let s0 = null; if (!hit || best > 12) for (const s of st) { const d = Math.hypot(sx(s.x) - x, sy(s.y) - y); if (d < Math.min(best, 24)) { best = d; s0 = s.i } }
  if (s0 != null) { sel = null; selStation = s0 } else if (hit) { sel = hit } else sel = selStation = null;
  follow = false; $('list').scrollTop = 0; dirty = true; panel();
}

// ---- loop ----
let last = performance.now(), lastDraw = 0, lastSec = -1;
function tick(now) {
  const el = Math.min(1, (now - last) / 1000); last = now;
  if (live) [day, time] = israelNow();
  else if (playing) { time += el * speed; while (time >= DAY) { time -= DAY; day = wrap(day + 1) } planTick() }
  const gap = live || speed === 1 ? 200 : 0;       // real-time motion is slow: save battery
  if (dirty || ((live || playing) && now - lastDraw >= gap)) { lastDraw = now; draw() }
  const s = Math.floor(speed > 1 && playing ? now / 200 : time); if (s !== lastSec && (live || playing)) { lastSec = s; panel() }
  requestAnimationFrame(tick);
}
// ---- new versions ----
const VERSION = (document.currentScript.src.match(/v=(\d+)/) || [])[1] || '';
let toastTimer;
function toast(s, ms = 4000) { const e = $('toast'); e.textContent = s; e.hidden = false; clearTimeout(toastTimer); if (ms) toastTimer = setTimeout(() => { e.hidden = true }, ms) }
/** The refresh button: download a newer version if there is one, then restart with it. */
async function update() {
  const b = $('update'); if (b.classList.contains('busy')) return; b.classList.add('busy'); toast('Checking for a new version…', 0);
  try {
    const m = /VERSION = (\d+)/.exec(await (await fetch('sw.js?now=' + Date.now(), { cache: 'no-store' })).text()); if (!m) throw 0;
    if (+m[1] <= +VERSION) return toast(`You have the latest version (${VERSION})`);
    toast(`Downloading version ${m[1]}…`, 0);
    const has = async () => (await caches.keys()).join() === 'israel-trains-v' + m[1], reg = await navigator.serviceWorker.getRegistration(); await reg?.update();
    for (let n = 0; n < 120 && !await has(); n++) await new Promise(r => setTimeout(r, 500));
    if (!await has()) return toast('The download did not finish. Please try again.');
    store.set('updated', 1); location.reload();
  } catch { toast(navigator.onLine ? 'Could not check. Please try again.' : 'No internet. The app keeps working offline.') }
  finally { b.classList.remove('busy') }
}
async function main() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  $('update').onclick = update; if (store.get('updated')) { store.set('updated', ''); toast('Updated to version ' + VERSION) }
  D = await (await fetch('data/data.json')).json();
  for (const [a, b, g] of D.segs) segs.set(a + '-' + b, mkSeg(dec(g)));
  trips = D.trips.map(([p, cal, base, tt], id) => {
    const arr = [], dep = []; let t = base; for (let i = 0; i < tt.length; i += 2) { t += tt[i]; arr.push(t); t += tt[i + 1]; dep.push(t) }
    const [num = '', plat = {}, by] = D.info?.[id] || [];
    return { id, num, plat, by, p: D.patterns[p], n: arr.length, cal, arr, dep, end: arr[arr.length - 1], routes: new Set(), way: {} };
  });
  const find = re => { const i = D.stations.findIndex(s => re.test(s[0])); if (i < 0) throw Error('Station missing: ' + re); return i };
  const net = find(/נתיבות/), sha = find(/השלום/), jer = find(/ירושלים.*נבון/);
  const bsh = find(/באר שבע צפון/), mod = find(/^מודיעין מרכז/), air = find(/נתב/), sav = find(/^תל אביב מרכז/);
  routes = [{ id: 'a', from: net, to: sha }, { id: 'b', from: sha, to: jer }, { id: 'all' }, { id: 'mod', from: sha, to: mod }, { id: 'air', from: sha, to: air },
    { id: 'bsh', from: sha, to: bsh }, { id: 'nbs', from: net, to: bsh }, { id: 'sav', from: sha, to: sav }];
  for (const r of routes) r.small = r.id.length > 1 && r.from != null;
  st = D.stations.map((s, i) => ({ i, x: px(s[2]), y: py(s[3]), main: [net, sha, jer].includes(i), rank: 0 }));
  for (const t of trips) for (const i of t.p) st[i].rank++;
  for (const r of routes) {
    r.stops = new Set(); r.segs = []; if (r.from == null) continue; const use = new Set();
    const mark = (t, a, b, way) => {
      const i = t.p.indexOf(a), j = t.p.indexOf(b); if (i < 0 || j <= i) return; t.way[r.id] = way; t.routes.add(r.id);
      for (let k = i; k <= j; k++) { r.stops.add(t.p[k]); if (k < j) use.add(t.p[k] + '-' + t.p[k + 1]) }
    };
    for (const [a, b, way] of [[r.from, r.to, 1], [r.to, r.from, -1]]) {
      for (const t of trips) mark(t, a, b, way);
    }
    r.segs = [...use].map(k => segs.get(k)); r.path = toPath(r.segs.map(s => s.pts));
  }
  P = { tracks: tiles(D.tracks.map(t => [t]), 0, 1e5) };
  setRoute(routes.find(r => r.id === store.get('route')) || routes.find(r => r.id === 'all'));
  [day, time] = israelNow(); planInit([net, sha, jer, bsh, mod, air, sav]); renderRoutes(); bind(); resize(); fit(); sync(); requestAnimationFrame(tick);
  // background map: painted as soon as it is ready, the trains do not wait for it
  const m = await fetch('data/map.json').then(r => r.json()).catch(() => null); if (!m) return;
  for (const k of ['sea', 'lakes', 'reserves', 'woods', 'parks', 'towns']) m[k] = tiles(m[k], 1);
  m.roads = m.roads.map(r => tiles(r.map(l => [l]), 0)); for (const p of m.places) { p[2] = px(p[2]); p[3] = py(p[3]) }
  M = m; touch();
}
main().catch(e => { $('list').innerHTML = `<p>Could not load the timetable. Connect to the internet once, then reload. (${esc(String(e.message || e))})</p>` });
