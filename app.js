'use strict';
const $ = id => document.getElementById(id);
const DAY = 86400, SPEEDS = [1, 10, 30, 60, 300];
const store = { get(k) { try { return localStorage.getItem(k) } catch { return null } }, set(k, v) { try { localStorage.setItem(k, v) } catch {} } };
let D, st, segs = new Map(), trips, routes, route, lang = store.get('lang') || 'en';
let autoFit = true, live = true, playing = false, speed = +store.get('speed') || 60;
let day, time;              // viewed service date (yyyy-mm-dd) and seconds since its midnight
let sel = null, selStation = null, dayCache = {}, theme = {};

// ---- dates (always Israel time, whatever the iPad's own time zone is) ----
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
function israelNow() {
  const p = {}, n = new Date(); for (const x of fmt.formatToParts(n)) p[x.type] = x.value;
  return [`${p.year}-${p.month}-${p.day}`, +p.hour * 3600 + +p.minute * 60 + +p.second + n.getMilliseconds() / 1000];
}
const dnum = s => Date.parse(s + 'T00:00:00Z') / 864e5;
const dstr = n => new Date(n * 864e5).toISOString().slice(0, 10);
const hm = t => { t = Math.floor(((t % DAY) + DAY) % DAY / 60); return String(t / 60 | 0).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0') };
const nm = i => D.stations[i][lang === 'he' ? 0 : 1];
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Outside the downloaded timetable, reuse the nearest week that is in it.
function feedDay(n) {
  const s = dnum(D.start), e = s + D.days - 1; let shifted = false;
  while (n > e) { n -= 7; shifted = true }
  while (n < s) { n += 7; shifted = true }
  return [n - s, shifted];
}
function tripsOn(n) {
  const [i] = feedDay(n);
  return dayCache[i] ||= trips.filter(t => D.cals[t.cal][i] === '1');
}
/** Trains around the viewed time, with their clock offset. Yesterday's list covers trains running past midnight. */
function around() {
  const n = dnum(day), out = [];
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
    return { i, stopped: true, pos: along(g, i < t.n - 1 ? 0 : 1) };
  }
  return { i, stopped: false, pos: along(segs.get(t.p[i] + '-' + t.p[i + 1]), ease(s - t.dep[i], t.arr[i + 1] - t.dep[i] || 1)) };
}

// ---- view ----
const cv = $('map'), cx = cv.getContext('2d'), base = document.createElement('canvas'), bx = base.getContext('2d');
let W = 0, H = 0, dpr = 1, view = { x: 0, y: 0, k: 6 }, baseDirty = true, dirty = true, P = {}, hits = [];
const sx = x => (x - view.x) * view.k + W / 2, sy = y => (y - view.y) * view.k + H / 2;
function touch() { baseDirty = dirty = true }
function resize() {
  const r = cv.getBoundingClientRect(); W = r.width; H = r.height; dpr = Math.min(window.devicePixelRatio || 1, 2);
  for (const c of [cv, base]) { c.width = W * dpr; c.height = H * dpr } if (autoFit && route) fit(); touch();
}
function readTheme() { const s = getComputedStyle(document.documentElement); for (const k of ['sea', 'land', 'lake', 'rail', 'text', 'dim', 'panel', 'a', 'b', 'other']) theme[k] = s.getPropertyValue('--' + k).trim(); touch() }
function fit() {
  autoFit = true;
  let pts;
  if (route.from == null) pts = st.map(s => [s.x, s.y]); else { pts = []; for (const s of route.segs) pts.push(...s.pts) }
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), a = Math.min(...xs), b = Math.max(...xs), c = Math.min(...ys), d = Math.max(...ys);
  view = { x: (a + b) / 2, y: (c + d) / 2, k: Math.min((W - 130) / (b - a || 1), (H - 100) / (d - c || 1)) }; touch();
}
const color = t => t.routes.has('a') ? theme.a : t.routes.has('b') ? theme.b : theme.other;
const colorVar = t => t.routes.has('a') ? 'var(--a)' : t.routes.has('b') ? 'var(--b)' : 'var(--other)';
const inRoute = t => route.from == null || t.routes.has(route.id);

function drawBase() {
  baseDirty = false; const g = bx, k = view.k;
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = theme.sea; g.fillRect(0, 0, W, H);
  g.setTransform(dpr * k, 0, 0, dpr * k, dpr * (W / 2 - view.x * k), dpr * (H / 2 - view.y * k));
  g.fillStyle = theme.land; g.fill(P.land, 'evenodd'); g.fillStyle = theme.lake; g.fill(P.lakes, 'evenodd');
  g.lineJoin = g.lineCap = 'round'; g.strokeStyle = theme.rail; g.lineWidth = 1.6 / k; g.stroke(P.tracks);
  for (const r of routes) if (r.path && (route.from == null || r === route)) { g.strokeStyle = theme[r.id]; g.globalAlpha = .45; g.lineWidth = 4 / k; g.stroke(r.path); g.globalAlpha = 1 }
  // stations: focus stations claim label space first
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const boxes = [], on = route.stops, order = [...st].sort((a, b) => b.rank - a.rank);
  const pr = s => (s.key ? 2 : 0) + (on.has(s.i) ? 1 : 0); order.sort((a, b) => pr(b) - pr(a));
  for (const s of order) {
    const x = sx(s.x), y = sy(s.y); if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
    const strong = s.key, r = strong ? 5 : 3;
    g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = theme.panel; g.fill(); g.lineWidth = strong ? 2.5 : 1.5; g.strokeStyle = strong ? theme.text : theme.dim; g.stroke();
    g.font = `${strong ? 650 : 450} ${strong ? 15 : 12.5}px -apple-system,system-ui,sans-serif`;
    const w = g.measureText(nm(s.i)).width, h = strong ? 18 : 15;
    for (const [bxx, byy] of [[x + r + 5, y - h / 2], [x - r - 5 - w, y - h / 2], [x - w / 2, y - r - h - 2], [x - w / 2, y + r + 3]]) {
      const b = [bxx - 2, byy, bxx + w + 2, byy + h];
      if (b[0] < 0 || b[2] > W || boxes.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) continue;
      boxes.push(b); g.direction = 'ltr'; g.textAlign = 'left'; g.textBaseline = 'middle';
      g.lineWidth = 3.5; g.strokeStyle = theme.land; g.strokeText(nm(s.i), bxx, byy + h / 2);
      g.fillStyle = strong || on.has(s.i) ? theme.text : theme.dim; g.fillText(nm(s.i), bxx, byy + h / 2); break;
    }
  }
}
function draw() {
  dirty = false;
  const act = []; for (const [t, off] of around()) { const l = locate(t, time - off); if (l) act.push([t, l, off]) }
  if (sel) { const l = locate(sel.t, time - sel.off); if (l && follow) { autoFit = false; view.x = l.pos[0]; view.y = l.pos[1]; baseDirty = true } }
  if (baseDirty) drawBase();
  cx.setTransform(1, 0, 0, 1, 0, 0); cx.drawImage(base, 0, 0); cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  hits = []; act.sort((a, b) => a[0].routes.size - b[0].routes.size);
  for (const [t, l, off] of act) {
    const on = inRoute(t), me = sel && sel.t === t && sel.off === off, a = l.pos[2], s = (me ? 1.5 : on ? (t.routes.size ? 1.1 : .85) : .6) * Math.max(.6, Math.min(1.15, .4 + view.k / 22));
    // each direction sits on its own side of the line, so trains that meet stay visible
    const x = sx(l.pos[0]) + Math.sin(a) * 5 * s, y = sy(l.pos[1]) - Math.cos(a) * 5 * s;
    if (x < -30 || y < -30 || x > W + 30 || y > H + 30) continue;
    hits.push([x, y, t, off, on]);
    cx.save(); cx.translate(x, y); cx.rotate(a); cx.scale(s, s); cx.globalAlpha = on ? 1 : .55;
    cx.beginPath(); cx.moveTo(-9, -4.5); cx.lineTo(4, -4.5); cx.quadraticCurveTo(10, -4, 11, 0); cx.quadraticCurveTo(10, 4, 4, 4.5); cx.lineTo(-9, 4.5); cx.closePath();
    cx.lineWidth = 3; cx.strokeStyle = me ? theme.text : theme.panel; cx.stroke(); cx.fillStyle = color(t); cx.fill(); cx.restore();
  }
}

// ---- panel ----
let lastPanel = '', follow = false;
function setHTML(h) { if (h === lastPanel) return; lastPanel = h; $('list').innerHTML = h }
function panel() {
  $('clock').innerHTML = hm(time) + `<small>:${String(Math.floor(time) % 60).padStart(2, '0')}</small>`;
  const dt = new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  $('when').textContent = dt + (live ? ', now' : '');
  const shifted = feedDay(dnum(day))[1];
  $('note').hidden = !shifted;
  if (shifted) $('note').textContent = `This date is outside the saved timetable (${D.start} to ${dstr(dnum(D.start) + D.days - 1)}). Showing the same weekday from the nearest saved week.`;
  if (document.activeElement !== $('slider') || !dragging) $('slider').value = time;
  if ($('date').value !== day) $('date').value = day;
  setHTML(sel ? tripHTML() : selStation != null ? stationHTML() : listHTML());
}
const fromTo = (a, b) => lang === 'he' ? `<bdi dir="rtl">${esc(nm(a))} ← ${esc(nm(b))}</bdi>` : `${esc(nm(a))} to ${esc(nm(b))}`;
const inMin = s => { const m = Math.floor(s / 60); return m < 1 ? 'now' : m < 60 ? `in ${m} min` : `in ${m / 60 | 0} h ${m % 60} min` };
const platform = (t, s) => t.plat[s] ? `platform ${t.plat[s]}` : '';
const facts = (...a) => a.filter(Boolean).join(' · ');
const row = (t, off, main, sub, tag) => `<button class="row" style="--c:${colorVar(t)}" data-t="${t.id}" data-o="${off}"><b>${main}</b><span>${sub}</span><em>${tag}</em></button>`;
function legHTML(a, b, title) {
  const rows = [], next = [];
  const all = around(); for (const t of tripsOn(dnum(day) + 1)) all.push([t, DAY]);
  for (const [t, off] of all) {
    const i = t.p.indexOf(a), j = t.p.indexOf(b); if (i < 0 || j <= i) continue;
    const d = t.dep[i] + off, r = t.arr[j] + off;
    if (d <= time && r > time) rows.push([d, row(t, off, `${hm(d)} – ${hm(r)}`, facts(Math.round((r - d) / 60) + ' min', t.num && 'train ' + t.num, platform(t, a)), 'on the way')]);
    else if (d > time) next.push([d, row(t, off, `${hm(d)} – ${hm(r)}`, facts(Math.round((r - d) / 60) + ' min', t.num && 'train ' + t.num, platform(t, a)), inMin(d - time))]);
  }
  next.sort((x, y) => x[0] - y[0]); rows.sort((x, y) => x[0] - y[0]);
  return `<h2>${title}</h2>` + (rows.concat(next.slice(0, 4)).map(x => x[1]).join('') || '<p>No direct trains in the next day.</p>');
}
function listHTML() {
  const legs = routes.filter(r => r.from != null && (route.from == null || r === route));
  return legs.map(r => legHTML(r.from, r.to, fromTo(r.from, r.to)) + legHTML(r.to, r.from, fromTo(r.to, r.from))).join('') +
    `<p>Positions are calculated from the timetable, so delays are not shown. Timetable: Ministry of Transport, saved ${D.built}.${D.infoSeen ? ` Train numbers and platforms: rail.co.il, as listed on ${D.infoSeen}. Platforms can change, so check the station sign.` : ''} Rails: © OpenStreetMap contributors, Overture Maps Foundation. Coastline: Natural Earth.</p>`;
}
function stationHTML() {
  const i = selStation, rows = [], all = around(); for (const t of tripsOn(dnum(day) + 1)) all.push([t, DAY]);
  for (const [t, off] of all) { const k = t.p.indexOf(i); if (k < 0 || k === t.n - 1) continue; const d = t.dep[k] + off; if (d >= time) rows.push([d, row(t, off, hm(d), facts('to ' + esc(nm(t.p[t.n - 1])), t.num && 'train ' + t.num, platform(t, i)), inMin(d - time))]) }
  rows.sort((a, b) => a[0] - b[0]);
  return `<button class="back" data-back>‹ Back</button><h2>Next from ${esc(nm(i))}</h2>` + (rows.slice(0, 14).map(r => r[1]).join('') || '<p>No departures in the next day.</p>');
}
function tripHTML() {
  const { t, off } = sel, s = time - off, keys = new Set(st.filter(x => x.key).map(x => x.i));
  let where = 'Has arrived'; const l = locate(t, s);
  if (s < t.dep[0]) where = 'Leaves ' + inMin(t.dep[0] - s); else if (l) where = l.stopped ? `At ${esc(nm(t.p[l.i]))}` : `Next stop ${esc(nm(t.p[l.i + 1]))}, ${inMin(t.arr[l.i + 1] - s)}`;
  return `<button class="back" data-back>‹ Back</button> <button class="back" data-follow>${follow ? 'Stop following' : 'Follow on map'}</button><h2>${fromTo(t.p[0], t.p[t.n - 1])}</h2><p>${facts(t.num && 'Train ' + t.num, where)}</p><div style="--c:${colorVar(t)}">` +
    t.p.map((p, i) => `<div class="stop${s >= t.arr[i] ? ' past' : ''}${keys.has(p) ? ' key' : ''}"><span>${hm(i ? t.arr[i] : t.dep[0])}</span><i></i><span>${esc(nm(p))}${t.plat[p] ? `<small>platform ${t.plat[p]}</small>` : ''}</span></div>`).join('') + '</div>';
}
$('list').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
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
  $('lang').textContent = lang === 'he' ? 'EN' : 'עב'; dirty = true; panel();
}
function renderRoutes() {
  $('routes').innerHTML = routes.map(r => `<button data-r="${r.id}" style="--c:var(--${r.id === 'all' ? 'other' : r.id})"><i></i>${r.from == null ? 'All trains' : esc(nm(r.from)) + ' ⇄ ' + esc(nm(r.to))}</button>`).join('');
}
function bind() {
  let dragStart; const S = $('slider');
  $('now').onclick = () => { live = true; playing = false; [day, time] = israelNow(); sync() };
  $('play').onclick = () => { if (playing) playing = false; else { playing = true; live = false } sync() };
  $('speed').onclick = () => { speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; store.set('speed', speed); sync() };
  S.addEventListener('pointerdown', () => { dragging = true }); for (const e of ['pointerup', 'pointercancel', 'change']) S.addEventListener(e, () => { dragging = false });
  S.oninput = () => { live = false; time = +S.value; sync() };
  $('date').onchange = e => { if (e.target.value) { live = false; day = e.target.value; sel = null } sync() };
  $('routes').onclick = e => { const b = e.target.closest('button'); if (!b) return; route = routes.find(r => r.id === b.dataset.r); store.set('route', route.id); sel = selStation = null; follow = false; fit(); sync() };
  $('fit').onclick = () => { follow = false; fit(); panel() };
  $('lang').onclick = () => { lang = lang === 'he' ? 'en' : 'he'; store.set('lang', lang); renderRoutes(); touch(); sync() };

  const pts = new Map(); let moved = 0;
  const mid = () => { const a = [...pts.values()]; return a.length > 1 ? [(a[0][0] + a[1][0]) / 2, (a[0][1] + a[1][1]) / 2, Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1])] : [a[0][0], a[0][1], 0] };
  const at = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] };
  const zoom = (x, y, f) => { const k = Math.max(1.5, Math.min(2500, view.k * f)); view.x += (x - W / 2) * (1 / view.k - 1 / k); view.y += (y - H / 2) * (1 / view.k - 1 / k); view.k = k; autoFit = false; touch() };
  cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, at(e)); moved = pts.size > 1 ? 99 : 0 });
  cv.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return; const a = mid(); pts.set(e.pointerId, at(e)); const b = mid();
    moved += Math.hypot(b[0] - a[0], b[1] - a[1]); if (moved < 6) return;
    follow = autoFit = false; view.x -= (b[0] - a[0]) / view.k; view.y -= (b[1] - a[1]) / view.k; if (a[2] && b[2]) zoom(b[0], b[1], b[2] / a[2]); touch();
  });
  const up = e => { const p = pts.get(e.pointerId); pts.delete(e.pointerId); if (e.type === 'pointerup' && p && moved < 6 && !pts.size) tap(p[0], p[1]) };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', e => { e.preventDefault(); const [x, y] = at(e); zoom(x, y, Math.exp(-e.deltaY * .002)) }, { passive: false });
  for (const g of ['gesturestart', 'dblclick']) document.addEventListener(g, e => e.preventDefault());
  addEventListener('resize', resize); new ResizeObserver(resize).observe(cv);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', readTheme);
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
  else if (playing) { time += el * speed; while (time >= DAY) { time -= DAY; day = dstr(dnum(day) + 1) } }
  const gap = live || speed === 1 ? 200 : 0;       // real-time motion is slow: save battery
  if (dirty || ((live || playing) && now - lastDraw >= gap)) { lastDraw = now; draw() }
  const s = Math.floor(speed > 1 && playing ? now / 200 : time); if (s !== lastSec && (live || playing)) { lastSec = s; panel() }
  requestAnimationFrame(tick);
}
async function main() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  D = await (await fetch('data/data.json')).json();
  for (const [a, b, g] of D.segs) segs.set(a + '-' + b, mkSeg(dec(g)));
  trips = D.trips.map(([p, cal, base, tt], id) => {
    const arr = [], dep = []; let t = base; for (let i = 0; i < tt.length; i += 2) { t += tt[i]; arr.push(t); t += tt[i + 1]; dep.push(t) }
    const [num = '', plat = {}] = D.info?.[id] || [];
    return { id, num, plat, p: D.patterns[p], n: arr.length, cal, arr, dep, end: arr[arr.length - 1], routes: new Set() };
  });
  const find = re => { const i = D.stations.findIndex(s => re.test(s[0])); if (i < 0) throw Error('Station missing: ' + re); return i };
  const net = find(/נתיבות/), sha = find(/השלום/), jer = find(/ירושלים.*נבון/);
  routes = [{ id: 'all' }, { id: 'a', from: net, to: sha }, { id: 'b', from: sha, to: jer }];
  st = D.stations.map((s, i) => ({ i, x: px(s[2]), y: py(s[3]), key: [net, sha, jer].includes(i), rank: 0 }));
  for (const t of trips) for (const i of t.p) st[i].rank++;
  for (const r of routes) {
    r.stops = new Set(); r.segs = []; if (r.from == null) continue; const use = new Set();
    for (const t of trips) {
      let i = t.p.indexOf(r.from), j = t.p.indexOf(r.to); if (i < 0 || j < 0) continue; if (i > j) [i, j] = [j, i];
      t.routes.add(r.id); for (let k = i; k <= j; k++) { r.stops.add(t.p[k]); if (k < j) use.add(t.p[k] + '-' + t.p[k + 1]) }
    }
    r.segs = [...use].map(k => segs.get(k)); r.path = toPath(r.segs.map(s => s.pts));
  }
  P = { land: toPath(D.land.map(dec), 1), lakes: toPath(D.lakes.map(dec), 1), tracks: toPath(D.tracks.map(dec)) };
  route = routes.find(r => r.id === store.get('route')) || routes[0];
  [day, time] = israelNow(); readTheme(); renderRoutes(); bind(); resize(); fit(); sync(); requestAnimationFrame(tick);
}
main().catch(e => { $('list').innerHTML = `<p>Could not load the timetable. Connect to the internet once, then reload. (${esc(String(e.message || e))})</p>` });
