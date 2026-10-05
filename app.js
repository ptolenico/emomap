/* Affect Routes
 * Draw delivery routes as single lines and paint stretches of them with
 * emotion line styles (EmotionLines). Routes are stored as LineStrings;
 * each route carries a list of painted stretches as fractions of its length.
 */
(function () {
  'use strict';

  const E = window.EmotionLines;
  const START = { center: [16.372, 48.198], zoom: 13.2 }; // Vienna, incl. Favoriten
  const STORE_KEY = 'affect-routes-v1';
  const ORDER = ['neutral', 'happiness', 'sadness', 'fear', 'anger', 'tired', 'surprise', 'disgust', 'stressed', 'lost'];
  const API = 'api/routes.php';
  const PIN_ORDER = ['pickup', 'dropoff', 'barrier', 'wait', 'activity', 'exchange', 'danger', 'violation'];
  const PIN_LABEL = { pickup: 'Pick up', dropoff: 'Drop off', barrier: 'Barrier', wait: 'Wait', activity: 'Activity time', exchange: 'Exchange', danger: 'Danger', violation: 'Violation' };
  const PIN_PREVIEW_VB = { pickup: '-12 -12 24 24', dropoff: '-12 -12 24 24', barrier: '-12 -12 24 24', wait: '-12 -12 24 24', activity: '-12 -12 24 24', exchange: '-11 -22 22 25', danger: '-12 -12 24 24', violation: '-14 -16 28 26' };
  const PIN_PROMPT = { pickup: 'What did you pick up?', dropoff: 'What did you drop off?', barrier: 'What kind of obstacle?', wait: 'How long did you wait?', activity: 'What activity took place?', exchange: 'What was said?', danger: 'What was dangerous?', violation: 'What kind of violation?' };
  const PIN_PLACEHOLDER = { pickup: 'e.g. parcel, groceries', dropoff: 'e.g. delivered, left at door', barrier: 'e.g. parked car, scaffolding', wait: 'e.g. 5 min, red light', activity: 'e.g. loading, sorting', exchange: 'Type here…', danger: 'e.g. aggressive driver, pothole', violation: 'e.g. ran red light, wrong way' };
  const LABEL = Object.fromEntries(ORDER.map((k) => [k, E.EMOTIONS[k].label]));
  const HIT_PX = 14;
  const LANE_STEP_PX = 14; // px between adjacent lanes in a bundle
  const OVERLAP_CELL  = 20; // spatial hash cell size (px)
  let laneCache = null;    // { key: string, offsets: Map<routeId, number> }

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------------------------------------------------------------- state
  const state = {
    routes: [],            // { id, name, coords: [[lng, lat], …], segs: [{ a, b, e }] }
    activeId: null,
    settings: { animated: !reduceMotion, scale: 1.4, basemap: 100, fanRoutes: true }
  };
  const ui = {
    mode: 'draw',
    brush: 'fear',
    pinType: 'barrier',
    drawing: null,         // { coords: [], appendTo: id | null }
    cursor: null,          // [x, y] screen position while drawing
    paintStart: null,      // { routeId, f }
    hover: null,           // { routeId, f, x, y }
    hoverRoute: null,      // id of route hovered on the map or in the panel list
    drag: null,            // { routeId, i }
    editingPin: null,      // { routeId, idx } — exchange pin whose text is being edited
    confirmDelete: null,
    confirmDeleteAll: false
  };
  let viewVersion = 0, geomVersion = 0, needsRender = true;
  const undoStack = [];

  const byId = (id) => state.routes.find((r) => r.id === id);
  const active = () => byId(state.activeId);

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (saved && Array.isArray(saved.routes)) {
        state.routes = saved.routes.filter((r) => Array.isArray(r.coords) && r.coords.length >= 2);
        state.routes.forEach((r) => {
          if (!Array.isArray(r.segs)) r.segs = [];
          if (!Array.isArray(r.detours)) r.detours = [];
          if (!Array.isArray(r.pins)) r.pins = [];
        });
        state.activeId = saved.activeId;
        Object.assign(state.settings, saved.settings || {});
        if (reduceMotion) state.settings.animated = false;
        const fanCb = $('fan-routes');
        if (fanCb) fanCb.checked = state.settings.fanRoutes !== false;
      }
    } catch (e) { /* storage unavailable: start empty */ }
    if (!byId(state.activeId)) state.activeId = state.routes.length ? state.routes[0].id : null;
    if (state.routes.length) ui.mode = 'paint';
  }
  let saveTimer = 0;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { localStorage.setItem(STORE_KEY, JSON.stringify({ routes: state.routes.map(plain), activeId: state.activeId, settings: state.settings })); } catch (e) { /* ignore */ }
    }, 250);
  }
  const plain = (r) => ({ id: r.id, name: r.name, coords: r.coords, segs: r.segs, detours: r.detours || [], pins: r.pins || [] });

  function pushUndo() {
    undoStack.push(JSON.stringify({ routes: state.routes.map(plain), activeId: state.activeId }));
    if (undoStack.length > 60) undoStack.shift();
  }
  function undo() {
    if (ui.drawing && ui.drawing.coords.length) { ui.drawing.coords.pop(); changed(); return; }
    const snap = undoStack.pop();
    if (!snap) { toast('Nothing to undo.'); return; }
    const s = JSON.parse(snap);
    state.routes = s.routes;
    state.activeId = byId(s.activeId) ? s.activeId : (state.routes[0] || {}).id || null;
    ui.paintStart = null;
    commit();
  }
  function changed() { geomVersion++; needsRender = true; }
  function commit() { changed(); save(); renderPanel(); }

  // ------------------------------------------------------------- geometry
  const R_EARTH = 6371008.8;
  function hav(p, q) {
    const toR = Math.PI / 180;
    const dLat = (q[1] - p[1]) * toR, dLng = (q[0] - p[0]) * toR;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(p[1] * toR) * Math.cos(q[1] * toR) * Math.sin(dLng / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  const metricCache = new WeakMap();
  function metrics(r) {
    let m = metricCache.get(r);
    if (m && m.v === geomVersion) return m;
    const cum = [0];
    for (let i = 1; i < r.coords.length; i++) cum.push(cum[i - 1] + hav(r.coords[i - 1], r.coords[i]));
    m = { v: geomVersion, cum, L: cum[cum.length - 1] || 0 };
    metricCache.set(r, m);
    return m;
  }
  function coordAt(r, meters) {
    const { cum } = metrics(r);
    let i = 1;
    while (i < cum.length - 1 && cum[i] < meters) i++;
    const seg = cum[i] - cum[i - 1] || 1, t = Math.max(0, Math.min(1, (meters - cum[i - 1]) / seg));
    const p = r.coords[i - 1], q = r.coords[i];
    return { c: [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t], i };
  }
  function sliceCoords(r, fa, fb) {
    const { cum, L } = metrics(r);
    const ma = fa * L, mb = fb * L;
    const A = coordAt(r, ma), B = coordAt(r, mb);
    const out = [A.c];
    for (let i = A.i; i < B.i; i++) if (cum[i] > ma && cum[i] < mb) out.push(r.coords[i]);
    out.push(B.c);
    return out;
  }
  const project = (coords) => coords.map((c) => { const p = map.project(c); return [p.x, p.y]; });

  // painted stretches -> full cover of [0, 1] with neutral gaps
  function pieces(r) {
    const out = [];
    let at = 0;
    for (const s of r.segs) {
      if (s.a > at + 1e-6) out.push({ a: at, b: s.a, e: 'neutral' });
      out.push({ a: s.a, b: s.b, e: s.e });
      at = s.b;
    }
    if (at < 1 - 1e-6) out.push({ a: at, b: 1, e: 'neutral' });
    return out;
  }
  function applyRange(r, a, b, e) {
    if (b - a < 1e-5) return;
    const out = [];
    for (const s of r.segs) {
      if (s.b <= a || s.a >= b) { out.push(s); continue; }
      if (s.a < a) out.push({ a: s.a, b: a, e: s.e });
      if (s.b > b) out.push({ a: b, b: s.b, e: s.e });
    }
    if (e !== 'neutral') out.push({ a, b, e });
    out.sort((x, y) => x.a - y.a);
    const merged = [];
    for (const s of out) {
      const last = merged[merged.length - 1];
      if (s.b - s.a < 1e-5) continue;
      if (last && last.e === s.e && Math.abs(last.b - s.a) < 1e-6) last.b = s.b;
      else merged.push({ a: s.a, b: s.b, e: s.e });
    }
    r.segs = merged;
  }
  // keep painted stretches at the same distances when a route is extended
  function rescaleSegs(r, oldL, newL) {
    if (!oldL || !newL) return;
    r.segs = r.segs.map((s) => ({ a: s.a * oldL / newL, b: Math.min(1, s.b * oldL / newL), e: s.e }));
    r.detours = (r.detours || []).map((d) => ({ a: d.a * oldL / newL, b: Math.min(1, d.b * oldL / newL) }));
    r.pins = (r.pins || []).map((p) => ({ f: p.f * oldL / newL, type: p.type })).filter((p) => p.f <= 1);
  }
  function applyDetour(r, a, b) {
    if (b - a < 1e-5) return;
    r.detours = (r.detours || []).filter((d) => d.b <= a || d.a >= b);
    r.detours.push({ a, b });
    r.detours.sort((x, y) => x.a - y.a);
  }

  const newId = () => 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  // painted stretches inside [a, b], re-expressed as fractions of that part
  function subSegs(segs, a, b) {
    const w = b - a;
    if (w <= 0) return [];
    return segs
      .filter((s) => s.b > a && s.a < b)
      .map((s) => ({ a: (Math.max(s.a, a) - a) / w, b: (Math.min(s.b, b) - a) / w, e: s.e }))
      .filter((s) => s.b - s.a > 1e-5);
  }
  function subDetours(detours, a, b) {
    const w = b - a;
    if (w <= 0) return [];
    return (detours || [])
      .filter((d) => d.b > a && d.a < b)
      .map((d) => ({ a: (Math.max(d.a, a) - a) / w, b: (Math.min(d.b, b) - a) / w }))
      .filter((d) => d.b - d.a > 1e-5);
  }
  function subPins(pins, a, b) {
    const w = b - a;
    if (w <= 0) return [];
    return (pins || []).filter((p) => p.f > a && p.f < b).map((p) => ({ f: (p.f - a) / w, type: p.type }));
  }
  // remove the stretch [a, b] from a route: trims an end, splits the route in two,
  // or deletes it when nothing is left. Returns what happened.
  function cutRange(r, a, b) {
    const { L } = metrics(r);
    const minF = 2 / Math.max(L, 1); // keep parts longer than ~2 m
    const before = a > minF ? { coords: sliceCoords(r, 0, a), segs: subSegs(r.segs, 0, a), detours: subDetours(r.detours, 0, a), pins: subPins(r.pins, 0, a) } : null;
    const after = b < 1 - minF ? { coords: sliceCoords(r, b, 1), segs: subSegs(r.segs, b, 1), detours: subDetours(r.detours, b, 1), pins: subPins(r.pins, b, 1) } : null;
    if (!before && !after) { removeRoute(r.id); return 'deleted'; }
    if (before && after) {
      r.coords = before.coords; r.segs = before.segs; r.detours = before.detours; r.pins = before.pins;
      const twin = { id: newId(), name: `${r.name} (2)`, coords: after.coords, segs: after.segs, detours: after.detours, pins: after.pins };
      state.routes.splice(state.routes.indexOf(r) + 1, 0, twin);
      return 'split';
    }
    const part = before || after;
    r.coords = part.coords; r.segs = part.segs; r.detours = part.detours; r.pins = part.pins;
    return 'trimmed';
  }
  function removeRoute(id) {
    const i = state.routes.findIndex((x) => x.id === id);
    if (i < 0) return;
    state.routes.splice(i, 1);
    if (state.activeId === id) {
      const next = state.routes[Math.min(i, state.routes.length - 1)];
      state.activeId = next ? next.id : null;
    }
    if (ui.paintStart && ui.paintStart.routeId === id) ui.paintStart = null;
  }
  function deleteRoute(id) {
    const r = byId(id);
    if (!r) return;
    pushUndo();
    removeRoute(id);
    ui.confirmDelete = null;
    toast(`${r.name} deleted. Undo (Ctrl Z) brings it back.`);
    commit();
  }

  // nearest route position to a screen point
  function nearest(pt, maxPx) {
    let best = null;
    const order = state.routes.slice().sort((x, y) => (y.id === state.activeId) - (x.id === state.activeId));
    for (const r of order) {
      const offsetPx = laneCache && state.settings.fanRoutes ? (laneCache.offsets.get(r.id) || 0) : 0;
      const P = offsetPoints(view(r).proj, offsetPx), { cum, L } = metrics(r);
      for (let i = 1; i < P.length; i++) {
        const [x1, y1] = P[i - 1], [x2, y2] = P[i];
        const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((pt[0] - x1) * dx + (pt[1] - y1) * dy) / len2));
        const x = x1 + dx * t, y = y1 + dy * t, d = Math.hypot(pt[0] - x, pt[1] - y);
        if (d <= maxPx && (!best || d < best.d - 0.5)) {
          best = { routeId: r.id, f: L ? (cum[i - 1] + t * (cum[i] - cum[i - 1])) / L : 0, x, y, d, P };
        }
      }
    }
    // clicks close to a route's ends snap to the end, so trimming and painting to the end is easy
    if (best) {
      const P = best.P, first = P[0], last = P[P.length - 1];
      if (Math.hypot(best.x - first[0], best.y - first[1]) < 12) { best.f = 0; best.x = first[0]; best.y = first[1]; }
      else if (Math.hypot(best.x - last[0], best.y - last[1]) < 12) { best.f = 1; best.x = last[0]; best.y = last[1]; }
      delete best.P;
    }
    return best;
  }

  // per-route screen geometry, cached until the view or the data changes
  const viewCache = new WeakMap();
  function view(r) {
    const key = viewVersion + ':' + geomVersion;
    let v = viewCache.get(r);
    if (v && v.key === key) return v;
    v = { key, proj: project(r.coords), pieces: pieces(r).map((p) => ({ ...p, pts: project(sliceCoords(r, p.a, p.b)) })) };
    viewCache.set(r, v);
    return v;
  }

  // -------------------------------------------------------------- drawing
  const lineOpts = (e, t) => ({
    scale: state.settings.scale,
    time: t,
    colour: E.EMOTIONS[e].hex
  });
  const poly = (pts) => pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');

  function offsetPoints(pts, offsetPx) {
    if (!offsetPx || pts.length < 2) return pts;
    return pts.map((p, i) => {
      const prev = pts[Math.max(0, i - 1)], next = pts[Math.min(pts.length - 1, i + 1)];
      const tx = next[0] - prev[0], ty = next[1] - prev[1];
      const len = Math.hypot(tx, ty) || 1;
      return [p[0] - ty / len * offsetPx, p[1] + tx / len * offsetPx];
    });
  }

  function computeLaneOffsets(routes) {
    const key = viewVersion + ':' + geomVersion;
    if (laneCache && laneCache.key === key) return laneCache.offsets;

    const grids = routes.map((r) => {
      const m = new Map();
      for (const [x, y] of view(r).proj) {
        const k = `${Math.floor(x / OVERLAP_CELL)},${Math.floor(y / OVERLAP_CELL)}`;
        if (!m.has(k)) m.set(k, true);
      }
      return m;
    });

    const adj = routes.map(() => new Set());
    for (let i = 0; i < routes.length; i++) {
      for (const [x, y] of view(routes[i]).proj) {
        const cx = Math.floor(x / OVERLAP_CELL), cy = Math.floor(y / OVERLAP_CELL);
        for (let j = 0; j < routes.length; j++) {
          if (i === j || adj[i].has(j)) continue;
          for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
            if (grids[j].has(`${cx + dx},${cy + dy}`)) { adj[i].add(j); adj[j].add(i); }
          }
        }
      }
    }

    const visited = new Uint8Array(routes.length);
    const offsets = new Map();
    for (let start = 0; start < routes.length; start++) {
      if (visited[start]) continue;
      const group = [];
      const queue = [start];
      while (queue.length) {
        const cur = queue.pop();
        if (visited[cur]) continue;
        visited[cur] = 1;
        group.push(cur);
        for (const nb of adj[cur]) if (!visited[nb]) queue.push(nb);
      }
      group.forEach((ri, lane) => {
        offsets.set(routes[ri].id, (lane - (group.length - 1) / 2) * LANE_STEP_PX);
      });
    }

    laneCache = { key, offsets };
    return offsets;
  }

  // The hovered route is drawn last, on top, with everything else dimmed beneath it.
  function routeMarkup(t, forExport) {
    const hovered = !forExport && byId(ui.hoverRoute);
    if (!hovered || state.routes.length < 2) return routeLayers(state.routes, t, forExport);
    const rest = state.routes.filter((r) => r !== hovered);
    return `<g opacity="0.15">${routeLayers(rest, t, false)}</g>` + routeLayers([hovered], t, false);
  }

  function routeLayers(routes, t, forExport) {
    const k = state.settings.scale;
    const laneOffsets = state.settings.fanRoutes && state.routes.length > 1
      ? computeLaneOffsets(state.routes)
      : null;
    let casing = '', lines = '', detours = '', markers = '', pins = '', labels = '';
    for (const r of routes) {
      const v = view(r), isActive = r.id === state.activeId && !forExport;
      const offsetPx = laneOffsets ? (laneOffsets.get(r.id) || 0) : 0;
      const proj = offsetPoints(v.proj, offsetPx);

      let rc = `<path d="${poly(proj)}" fill="none" stroke="#FFFFFF" stroke-opacity="${isActive ? 0.95 : 0.7}" stroke-width="${(isActive ? 13 : 11) * k}" stroke-linecap="round" stroke-linejoin="round"/>`;
      if (isActive) rc += `<path d="${poly(proj)}" fill="none" stroke="#1C211E" stroke-opacity=".18" stroke-width="${13 * k + 2}" stroke-linecap="round" stroke-linejoin="round" style="mix-blend-mode:multiply"/>` +
        `<path d="${poly(proj)}" fill="none" stroke="#FFFFFF" stroke-width="${13 * k}" stroke-linecap="round" stroke-linejoin="round"/>`;
      casing += rc;

      let rl = '';
      for (const p of v.pieces) rl += `<g data-e="${p.e}">${E.renderPoints(offsetPoints(p.pts, offsetPx), p.e, lineOpts(p.e, t))}</g>`;
      lines += rl;

      detours += detourMarkup(r, offsetPx);

      // Start marker: filled circle; end marker: hollow square
      const first = proj[0], last = proj[proj.length - 1];
      const rs = 5 * k, re = 4.5 * k;
      const rm = `<circle cx="${first[0].toFixed(1)}" cy="${first[1].toFixed(1)}" r="${(rs + 2.5).toFixed(1)}" fill="#FFFFFF" stroke="none"/>` +
                 `<circle cx="${first[0].toFixed(1)}" cy="${first[1].toFixed(1)}" r="${rs.toFixed(1)}" fill="#1C211E" stroke="none"/>` +
                 `<rect x="${(last[0] - re).toFixed(1)}" y="${(last[1] - re).toFixed(1)}" width="${(re * 2).toFixed(1)}" height="${(re * 2).toFixed(1)}" fill="#FFFFFF" stroke="#1C211E" stroke-width="${(1.5 * k).toFixed(1)}" rx="${k.toFixed(1)}"/>`;
      markers += rm;

      pins += pinsMarkup(r, offsetPx);

      // Route name label near the start marker
      const fsize = 10.5 * k, lx = first[0] + (rs + 6) * k, ly = first[1] + fsize * 0.35;
      labels += `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" font-family="'Comic Neue','Comic Sans MS',cursive" font-size="${fsize.toFixed(1)}" font-weight="700" fill="#1C211E" paint-order="stroke" stroke="#FFFFFF" stroke-width="${(2.5 * k).toFixed(1)}" stroke-linejoin="round">${esc(r.name)}</text>`;
    }
    return casing + lines + detours + markers + pins + labels;
  }

  function overlayMarkup(t) {
    const k = state.settings.scale;
    let html = routeMarkup(t, false);
    const r = active();

    // paint / cut / detour preview
    const ranging = ui.mode === 'paint' || ui.mode === 'cut' || ui.mode === 'detour';
    if (ranging && ui.paintStart) {
      const pr = byId(ui.paintStart.routeId);
      const s = ui.paintStart;
      if (pr) {
        const endF = ui.hover && ui.hover.routeId === s.routeId ? ui.hover.f : s.f;
        const a = Math.min(s.f, endF), b = Math.max(s.f, endF);
        const colour = ui.mode === 'cut' ? '#D1352B' : ui.mode === 'detour' ? DETOUR_COLOUR : E.EMOTIONS[ui.brush].hex;
        if (ui.mode === 'cut') html += cutMark(pr, a, b);
        else html = band(pr, a, b, colour, 0.28) + html;
        const p = project([coordAt(pr, s.f * metrics(pr).L).c])[0];
        html += `<circle cx="${p[0]}" cy="${p[1]}" r="${5 + 1.5 * k}" fill="${colour}" stroke="#FFFFFF" stroke-width="2"/>`;
      }
    }
    if (ranging && ui.hover) {
      const hColour = ui.mode === 'cut' ? '#D1352B' : ui.mode === 'detour' ? DETOUR_COLOUR : '#1C211E';
      html += `<circle cx="${ui.hover.x}" cy="${ui.hover.y}" r="${6 + 1.5 * k}" fill="none" stroke="${hColour}" stroke-width="1.5"/>`;
    }
    // pin mode preview
    if (ui.mode === 'pin' && ui.hover && !ui.editingPin) {
      html += `<g opacity="0.5">${pinSymbolSVG(ui.hover.x, ui.hover.y, ui.pinType, k, '')}</g>`;
    }
    // route being drawn
    if (ui.drawing) {
      const pts = project(ui.drawing.coords);
      const rubber = ui.cursor && pts.length ? [pts[pts.length - 1], ui.cursor] : null;
      if (pts.length > 1) html += `<path d="${poly(pts)}" fill="none" stroke="#1C211E" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
      if (rubber) html += `<path d="${poly(rubber)}" fill="none" stroke="#1C211E" stroke-width="1.5" stroke-dasharray="4 4"/>`;
      const startAt = ui.drawing.appendTo ? Math.max(0, pts.length - 1) : 0;
      pts.forEach((p, i) => { if (i >= startAt) html += `<circle cx="${p[0]}" cy="${p[1]}" r="${i === pts.length - 1 ? 4.5 : 3.5}" fill="#FFFFFF" stroke="#1C211E" stroke-width="1.5"/>`; });
    }
    // vertex handles
    if (ui.mode === 'edit' && r) {
      view(r).proj.forEach((p, i) => { html += `<circle class="handle" data-i="${i}" cx="${p[0]}" cy="${p[1]}" r="6"/>`; });
    }
    return html;
  }
  function band(r, a, b, colour, opacity) {
    if (b - a < 1e-5) return '';
    const pts = project(sliceCoords(r, a, b));
    return `<path d="${poly(pts)}" fill="none" stroke="${colour}" stroke-opacity="${opacity}" stroke-width="${22 * state.settings.scale}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  function cutMark(r, a, b) {
    if (b - a < 1e-5) return '';
    const d = poly(project(sliceCoords(r, a, b)));
    const w = 22 * state.settings.scale;
    return `<path d="${d}" fill="none" stroke="#FFFFFF" stroke-opacity=".85" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<path d="${d}" fill="none" stroke="#D1352B" stroke-width="1.6" stroke-dasharray="5 4"/>`;
  }
  const DETOUR_COLOUR = '#E07820';
  function bracketSVG(pivot, toward, k) {
    const tickH = 9 * k, armW = 7 * k, sw = 2 * k;
    const dx = toward[0] - pivot[0], dy = toward[1] - pivot[1];
    const m = Math.hypot(dx, dy) || 1;
    const tx = dx / m, ty = dy / m, nx = -ty, ny = tx;
    const top = [pivot[0] + nx * tickH, pivot[1] + ny * tickH];
    const bot = [pivot[0] - nx * tickH, pivot[1] - ny * tickH];
    const f = (n) => n.toFixed(1);
    const d = `M${f(top[0] + tx * armW)} ${f(top[1] + ty * armW)}L${f(top[0])} ${f(top[1])}L${f(bot[0])} ${f(bot[1])}L${f(bot[0] + tx * armW)} ${f(bot[1] + ty * armW)}`;
    return `<path d="${d}" fill="none" stroke="${DETOUR_COLOUR}" stroke-width="${sw.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  function detourMarkup(r, offsetPx = 0) {
    if (!r.detours || !r.detours.length) return '';
    const k = state.settings.scale;
    let html = '';
    for (const d of r.detours) {
      const pts = offsetPoints(project(sliceCoords(r, d.a, d.b)), offsetPx);
      if (pts.length < 2) continue;
      html += `<path d="${poly(pts)}" fill="none" stroke="${DETOUR_COLOUR}" stroke-opacity="0.18" stroke-width="${(20 * k).toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>`;
      html += bracketSVG(pts[0], pts[1], k);
      html += bracketSVG(pts[pts.length - 1], pts[pts.length - 2], k);
    }
    return html;
  }
  function truncateLabel(text, max) {
    const t = (text || '').trim();
    return t.length > max ? t.slice(0, max - 1) + '…' : t;
  }
  function splitForBubble(text, maxPerLine) {
    if (!text || !text.trim()) return [];
    const words = text.trim().split(/\s+/);
    const lines = [];
    let cur = '';
    for (const word of words) {
      if (lines.length >= 2) break;
      const test = cur ? `${cur} ${word}` : word;
      if (test.length <= maxPerLine) { cur = test; }
      else { if (cur) lines.push(cur); cur = word.slice(0, maxPerLine); }
    }
    if (cur && lines.length < 2) lines.push(cur);
    if (lines.length === 2 && text.trim().length > lines[0].length + lines[1].length + 1)
      lines[1] = lines[1].slice(0, maxPerLine - 1) + '…';
    return lines;
  }
  function savePinText() {
    if (!ui.editingPin) return;
    const r = byId(ui.editingPin.routeId);
    const pin = r && r.pins[ui.editingPin.idx];
    const inp = $('pin-text-input');
    if (pin) pin.text = inp ? inp.value.trim() : (pin.text || '');
    ui.editingPin = null;
    commit();
    updateHint();
  }
  function pinSymbolSVG(cx, cy, type, k, text) {
    const f = (n) => n.toFixed(1);
    const sw = 1.5 * k;
    const labelText = (lbl, yBase) => {
      const t = truncateLabel(lbl, 22);
      if (!t) return '';
      return `<text x="${f(cx)}" y="${f(yBase)}" text-anchor="middle" font-family="'Comic Neue','Comic Sans MS',cursive" font-size="${f(7.5*k)}" font-weight="700" fill="#1C211E" paint-order="stroke" stroke="#FFFFFF" stroke-width="${f(2*k)}" stroke-linejoin="round">${esc(t)}</text>`;
    };
    const arrowInCircle = (dir) => {
      const r = 9 * k;
      const tip = dir === 'up' ? cy - 5.5*k : cy + 5.5*k;
      const base = dir === 'up' ? cy + 4.5*k : cy - 4.5*k;
      const hb = dir === 'up' ? cy - 1*k : cy + 1*k;
      const hw = 1.5*k, hW = 3.5*k;
      const d = `M${f(cx)} ${f(tip)}L${f(cx-hW)} ${f(hb)}L${f(cx-hw)} ${f(hb)}L${f(cx-hw)} ${f(base)}L${f(cx+hw)} ${f(base)}L${f(cx+hw)} ${f(hb)}L${f(cx+hW)} ${f(hb)}Z`;
      return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r+2.5)}" fill="#FFFFFF" stroke="none"/>` +
             `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="#FFFFFF" stroke="#1C211E" stroke-width="${f(sw)}"/>` +
             `<path d="${d}" fill="#1C211E"/>`;
    };
    if (type === 'pickup')  return arrowInCircle('up')   + labelText(text, cy + 9*k + 11*k);
    if (type === 'dropoff') return arrowInCircle('down') + labelText(text, cy + 9*k + 11*k);
    if (type === 'barrier') {
      const r = 9 * k, d = 5 * k;
      return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r + 2.5)}" fill="#FFFFFF" stroke="none"/>` +
             `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="#FFFFFF" stroke="#1C211E" stroke-width="${f(sw)}"/>` +
             `<path d="M${f(cx-d)} ${f(cy-d)}L${f(cx+d)} ${f(cy+d)}M${f(cx+d)} ${f(cy-d)}L${f(cx-d)} ${f(cy+d)}" fill="none" stroke="#1C211E" stroke-width="${f(2.2*k)}" stroke-linecap="round"/>` +
             labelText(text, cy + r + 11*k);
    }
    if (type === 'wait') {
      const r = 9 * k;
      const hw = 4.5*k, hh = 5.5*k, nw = 1.5*k;
      const hourglass = `M${f(cx-hw)},${f(cy-hh)}H${f(cx+hw)}L${f(cx+nw)},${f(cy)}L${f(cx+hw)},${f(cy+hh)}H${f(cx-hw)}L${f(cx-nw)},${f(cy)}Z`;
      const sand = `M${f(cx-nw)},${f(cy+0.5*k)}L${f(cx+nw)},${f(cy+0.5*k)}L${f(cx+hw)},${f(cy+hh)}L${f(cx-hw)},${f(cy+hh)}Z`;
      return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r+2.5)}" fill="#FFFFFF" stroke="none"/>` +
             `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="#FFFFFF" stroke="#1C211E" stroke-width="${f(sw)}"/>` +
             `<path d="${hourglass}" fill="#FFFFFF" stroke="#1C211E" stroke-width="${f(1.5*k)}" stroke-linejoin="round"/>` +
             `<path d="${sand}" fill="#1C211E"/>` +
             labelText(text, cy + r + 11*k);
    }
    if (type === 'exchange') {
      const lines = splitForBubble(text || '', 22);
      const hasText = lines.length > 0;
      const charW = 5.1 * k, fsize = 9 * k, lineH = 12 * k;
      const padX = 6 * k, padY = 5 * k, br = 3 * k, lift = 9 * k;
      const bw = hasText ? Math.max(Math.max(...lines.map(l => l.length)) * charW + padX * 2, 20 * k) : 17 * k;
      const bh = hasText ? lines.length * lineH + padY * 2 : 11 * k;
      const bx = cx - bw / 2, by = cy - bh - lift;
      const tl = cx - 3 * k, tr = cx + 1 * k;
      const d = `M${f(bx+br)} ${f(by)}H${f(bx+bw-br)}Q${f(bx+bw)} ${f(by)} ${f(bx+bw)} ${f(by+br)}` +
                `V${f(by+bh-br)}Q${f(bx+bw)} ${f(by+bh)} ${f(bx+bw-br)} ${f(by+bh)}` +
                `H${f(tr)}L${f(cx)} ${f(cy-1.5*k)}L${f(tl)} ${f(by+bh)}` +
                `H${f(bx+br)}Q${f(bx)} ${f(by+bh)} ${f(bx)} ${f(by+bh-br)}V${f(by+br)}Q${f(bx)} ${f(by)} ${f(bx+br)} ${f(by)}Z`;
      let interior = '';
      if (hasText) {
        lines.forEach((line, i) => {
          interior += `<text x="${f(bx+padX)}" y="${f(by + padY + fsize + i * lineH)}" font-family="'Comic Neue','Comic Sans MS',cursive" font-size="${f(fsize)}" font-weight="700" fill="#1C211E">${esc(line)}</text>`;
        });
      } else {
        interior = `<line x1="${f(bx+3.5*k)}" y1="${f(by+3.5*k)}" x2="${f(bx+bw-3.5*k)}" y2="${f(by+3.5*k)}" stroke="#1C211E" stroke-width="${f(1.2*k)}" stroke-linecap="round"/>` +
                   `<line x1="${f(bx+3.5*k)}" y1="${f(by+7.5*k)}" x2="${f(bx+bw-6*k)}" y2="${f(by+7.5*k)}" stroke="#1C211E" stroke-width="${f(1.2*k)}" stroke-linecap="round"/>`;
      }
      return `<path d="${d}" fill="#FFFFFF" stroke="#1C211E" stroke-width="${f(sw)}" stroke-linejoin="round"/>` + interior;
    }
    if (type === 'violation') {
      const hw = 12*k, ht = hw * Math.sqrt(3);
      const top = cy - ht*2/3, bot = cy + ht/3;
      return `<polygon points="${f(cx)},${f(top)} ${f(cx+hw)},${f(bot)} ${f(cx-hw)},${f(bot)}" fill="#FFFFFF" stroke="#1C211E" stroke-width="${f(sw)}" stroke-linejoin="round"/>` +
             `<rect x="${f(cx - 1.7*k)}" y="${f(top + ht*0.19)}" width="${f(3.4*k)}" height="${f(ht*0.33)}" rx="${f(1.7*k)}" fill="#1C211E"/>` +
             `<circle cx="${f(cx)}" cy="${f(bot - ht*0.20)}" r="${f(2.0*k)}" fill="#1C211E"/>` +
             labelText(text, bot + 10*k);
    }
    if (type === 'danger') {
      const r = 9 * k;
      const bolt = `M${f(cx+2*k)},${f(cy-6*k)}L${f(cx-3*k)},${f(cy+1*k)}L${f(cx)},${f(cy+1*k)}L${f(cx-2*k)},${f(cy+6*k)}L${f(cx+3*k)},${f(cy-1*k)}L${f(cx)},${f(cy-1*k)}Z`;
      return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r+2.5)}" fill="#FFFFFF" stroke="none"/>` +
             `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="#FFFFFF" stroke="#1C211E" stroke-width="${f(sw)}"/>` +
             `<path d="${bolt}" fill="#1C211E"/>` +
             labelText(text, cy + r + 11*k);
    }
    if (type === 'activity') {
      const r = 9 * k;
      return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r + 2.5)}" fill="#FFFFFF" stroke="none"/>` +
             `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="#FFFFFF" stroke="#1C211E" stroke-width="${f(sw)}"/>` +
             `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r - 2.5*k)}" fill="none" stroke="#1C211E" stroke-width="${f(0.75*k)}" opacity="0.35"/>` +
             `<line x1="${f(cx)}" y1="${f(cy)}" x2="${f(cx - 1.5*k)}" y2="${f(cy - 5.5*k)}" stroke="#1C211E" stroke-width="${f(1.8*k)}" stroke-linecap="round"/>` +
             `<line x1="${f(cx)}" y1="${f(cy)}" x2="${f(cx + 4*k)}" y2="${f(cy - 2.5*k)}" stroke="#1C211E" stroke-width="${f(1.4*k)}" stroke-linecap="round"/>` +
             `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(k)}" fill="#1C211E"/>` +
             labelText(text, cy + r + 11*k);
    }
    return '';
  }
  function pinsMarkup(r, offsetPx = 0) {
    if (!r.pins || !r.pins.length) return '';
    const k = state.settings.scale;
    const { L } = metrics(r);
    const pos = r.pins.map((pin) => {
      const [x, y] = project([coordAt(r, pin.f * L).c])[0];
      if (!offsetPx) return [x, y];
      const fL = pin.f * L;
      const step = Math.min(5, L * 0.005);
      const a = project([coordAt(r, Math.max(0, fL - step)).c])[0];
      const b = project([coordAt(r, Math.min(L, fL + step)).c])[0];
      const tx = b[0] - a[0], ty = b[1] - a[1], len = Math.hypot(tx, ty) || 1;
      return [x - ty / len * offsetPx, y + tx / len * offsetPx];
    });

    // Assign stagger sides to pins whose screen centres are within 40px of each other
    const sides = r.pins.map(() => 0);
    for (let i = 1; i < pos.length; i++) {
      if (Math.hypot(pos[i][0] - pos[i - 1][0], pos[i][1] - pos[i - 1][1]) < 40) {
        if (sides[i - 1] === 0) sides[i - 1] = 1;
        sides[i] = -sides[i - 1];
      }
    }

    return r.pins.map((pin, i) => {
      let [cx, cy] = pos[i];
      if (sides[i] !== 0) {
        // Sample a short stretch of route to get the local tangent direction
        const dm = Math.min(5, L * 0.05);
        const a = project([coordAt(r, Math.max(0, pin.f * L - dm)).c])[0];
        const b = project([coordAt(r, Math.min(L, pin.f * L + dm)).c])[0];
        const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
        cx += (-dy / len) * 26 * k * sides[i];
        cy += (dx / len) * 26 * k * sides[i];
      }
      return pinSymbolSVG(cx, cy, pin.type, k, pin.text);
    }).join('');
  }

  // ------------------------------------------------------------------ map
  let map, overlay, veil;

  // style.json by default; another style file in this folder can be chosen
  // with ?style=style-raster-basemap-at.json
  async function getStyle() {
    const asked = new URLSearchParams(location.search).get('style');
    const file = asked && /^[\w.-]+\.json$/.test(asked) ? asked : 'style.json';
    try {
      const res = await fetch(file, { cache: 'no-cache' });
      if (!res.ok) throw new Error(res.status);
      return await res.json();
    } catch (e) {
      // e.g. opened from file:// without a server
      return window.AFFECT_ROUTES_FALLBACK_STYLE;
    }
  }

  async function init() {
    load();
    const style = await getStyle();
    const saved = active();
    map = new maplibregl.Map({
      container: 'map',
      style,
      center: style.center || START.center,
      zoom: style.zoom != null ? style.zoom : START.zoom,
      maxZoom: 20,
      attributionControl: { compact: true },
      canvasContextAttributes: { preserveDrawingBuffer: true }
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

    // a paper-coloured veil between basemap and routes fades any basemap style
    veil = document.createElement('div');
    veil.className = 'basemap-veil';
    map.getCanvasContainer().appendChild(veil);
    overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    overlay.setAttribute('class', 'route-overlay');
    map.getCanvasContainer().appendChild(overlay);
    applyBasemap();

    map.on('load', () => {
      if (saved) fitRoute(saved, false);
      checkShareHash();
    });
    map.on('move', () => { viewVersion++; needsRender = true; });
    map.on('resize', () => { viewVersion++; needsRender = true; });
    map.on('click', onMapClick);
    map.on('dblclick', onMapDblClick);
    map.on('mousemove', onMapMove);
    map.on('mouseout', () => { ui.cursor = null; ui.hover = null; setHoverRoute(null); needsRender = true; });

    overlay.addEventListener('pointerdown', onHandleDown);
    overlay.addEventListener('dblclick', onHandleDblClick);

    bindPanel();
    setMode(ui.mode);
    renderPanel();
    requestAnimationFrame(loop);
  }

  function loop(now) {
    if (state.settings.animated || needsRender) {
      try {
        overlay.innerHTML = overlayMarkup(state.settings.animated ? now / 1000 : null);
      } catch (e) { /* don't let one bad frame stop the loop forever */ }
      needsRender = false;
    }
    requestAnimationFrame(loop);
  }

  function fitRoute(r, animate) {
    const b = new maplibregl.LngLatBounds();
    r.coords.forEach((c) => b.extend(c));
    map.fitBounds(b, { padding: 80, maxZoom: 17, duration: animate === false ? 0 : 600 });
  }

  const VEIL_COLOUR = '255, 255, 255';
  const veilAlpha = () => (1 - state.settings.basemap / 100) * 0.92;
  function applyBasemap() {
    if (veil) veil.style.background = `rgba(${VEIL_COLOUR}, ${veilAlpha()})`;
  }

  // --------------------------------------------------------- interaction
  const pt = (e) => [e.point.x, e.point.y];

  function onMapClick(e) {
    if (ui.drag) return;
    if (ui.editingPin) savePinText();
    if (ui.mode === 'draw') {
      if (!ui.drawing) ui.drawing = { coords: [], appendTo: null };
      const last = ui.drawing.coords[ui.drawing.coords.length - 1];
      if (last) {
        const p = map.project(last);
        if (Math.hypot(p.x - e.point.x, p.y - e.point.y) < 4) return; // second click of a double-click
      }
      ui.drawing.coords.push([e.lngLat.lng, e.lngLat.lat]);
      changed(); updateHint();
      return;
    }
    const n = nearest(pt(e), HIT_PX);
    if (ui.mode === 'paint' || ui.mode === 'cut' || ui.mode === 'detour') {
      if (!n) { if (!state.routes.length) toast('Draw a route first.'); return; }
      if (n.routeId !== state.activeId) { state.activeId = n.routeId; renderPanel(); }
      if (!ui.paintStart || ui.paintStart.routeId !== n.routeId) {
        ui.paintStart = { routeId: n.routeId, f: n.f };
      } else {
        const r = byId(n.routeId);
        const a = Math.min(ui.paintStart.f, n.f), b = Math.max(ui.paintStart.f, n.f);
        ui.paintStart = null;
        if (b - a < 1e-4) { needsRender = true; updateHint(); return; }
        pushUndo();
        if (ui.mode === 'paint') applyRange(r, a, b, ui.brush);
        else if (ui.mode === 'detour') {
          applyDetour(r, a, b);
          toast('Detour marked. Mark another stretch or switch modes.');
        } else {
          const name = r.name, what = cutRange(r, a, b);
          toast(what === 'split' ? `${name} was split in two.` : what === 'deleted' ? `${name} was removed completely. Undo brings it back.` : `${name} was trimmed.`);
        }
        commit();
      }
      needsRender = true; updateHint();
      return;
    }
    if (ui.mode === 'edit' && n && n.routeId !== state.activeId) {
      state.activeId = n.routeId; needsRender = true; renderPanel();
    }
    if (ui.mode === 'pin') {
      if (!n) { if (!state.routes.length) toast('Draw a route first.'); return; }
      const r = byId(n.routeId);
      if (n.routeId !== state.activeId) { state.activeId = n.routeId; renderPanel(); }
      const kk = state.settings.scale;
      const { L } = metrics(r);
      const removeIdx = (r.pins || []).findIndex((pin) => {
        const pos = project([coordAt(r, pin.f * L).c])[0];
        return Math.hypot(n.x - pos[0], n.y - pos[1]) < 12 * kk;
      });
      if (removeIdx >= 0) {
        // Open editor for existing pin (all types support text)
        ui.editingPin = { routeId: r.id, idx: removeIdx };
        needsRender = true; updateHint();
        return;
      }
      pushUndo();
      if (!r.pins) r.pins = [];
      const newPin = { f: n.f, type: ui.pinType, text: '' };
      r.pins.push(newPin);
      r.pins.sort((a, b) => a.f - b.f);
      commit();
      ui.editingPin = { routeId: r.id, idx: r.pins.indexOf(newPin) };
      needsRender = true; updateHint();
    }
  }
  function onMapDblClick(e) {
    if (ui.mode === 'draw' || ui.mode === 'edit') e.preventDefault();
    if (ui.mode === 'draw' && ui.drawing) finishDrawing();
  }
  function setHoverRoute(id) {
    if (ui.hoverRoute !== id) { ui.hoverRoute = id; needsRender = true; }
  }
  function onMapMove(e) {
    const wrap = map.getContainer().parentElement;
    if (ui.mode === 'draw') {
      ui.cursor = pt(e);
      if (ui.drawing) needsRender = true;
      wrap.classList.remove('on-route');
      setHoverRoute(null);
      return;
    }
    const n = nearest(pt(e), HIT_PX);
    wrap.classList.toggle('on-route', !!n);
    if (!ui.drag) setHoverRoute(n ? n.routeId : null);
    if (ui.mode === 'paint' || ui.mode === 'cut' || ui.mode === 'detour' || ui.mode === 'pin') {
      ui.hover = n;
      needsRender = true;
    }
  }

  function startDrawing(appendTo) {
    ui.paintStart = null;
    const r = appendTo && byId(appendTo);
    ui.drawing = { coords: r ? r.coords.slice() : [], appendTo: r ? r.id : null };
    setMode('draw');
    changed();
  }
  function finishDrawing() {
    const d = ui.drawing;
    if (!d) return;
    // drop repeated points left by double-clicks
    const coords = d.coords.filter((c, i, arr) => {
      if (!i) return true;
      const p = map.project(arr[i - 1]), q = map.project(c);
      return Math.hypot(p.x - q.x, p.y - q.y) >= 4;
    });
    if (coords.length < 2) { toast('A route needs at least two points.'); return; }
    pushUndo();
    if (d.appendTo && byId(d.appendTo)) {
      const r = byId(d.appendTo);
      const oldL = metrics(r).L;
      r.coords = coords;
      changed();
      rescaleSegs(r, oldL, metrics(r).L);
      state.activeId = r.id;
      toast(`${r.name} extended.`);
    } else {
      const n = state.routes.length + 1;
      const r = { id: 'r' + Date.now().toString(36), name: `Route ${n}`, coords, segs: [], detours: [], pins: [] };
      state.routes.push(r);
      state.activeId = r.id;
      toast(`${r.name} saved. Pick a feeling, then click two points on the route to paint that stretch.`);
    }
    ui.drawing = null;
    commit();
    setMode('paint');
  }
  function cancelAction() {
    if (ui.editingPin) { savePinText(); return; }
    if (ui.drawing) { ui.drawing = null; changed(); }
    ui.paintStart = null;
    needsRender = true;
    updateHint();
  }

  // vertex editing
  function onHandleDown(e) {
    const h = e.target.closest('.handle');
    if (!h || ui.mode !== 'edit') return;
    e.preventDefault(); e.stopPropagation();
    const r = active();
    if (!r) return;
    pushUndo();
    ui.drag = { routeId: r.id, i: +h.dataset.i };
    map.dragPan.disable();
    const rect = map.getContainer().getBoundingClientRect();
    const move = (ev) => {
      const ll = map.unproject([ev.clientX - rect.left, ev.clientY - rect.top]);
      r.coords[ui.drag.i] = [ll.lng, ll.lat];
      changed();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      map.dragPan.enable();
      setTimeout(() => { ui.drag = null; }, 0);
      commit();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  function onHandleDblClick(e) {
    const h = e.target.closest('.handle');
    if (!h) return;
    e.preventDefault(); e.stopPropagation();
    const r = active();
    if (!r) return;
    if (r.coords.length <= 2) { toast('A route needs at least two points.'); return; }
    // the two pointerdowns of the double-click already pushed undo snapshots
    undoStack.pop();
    r.coords.splice(+h.dataset.i, 1);
    commit();
  }

  // --------------------------------------------------------------- panel
  function setMode(mode) {
    if (mode !== 'draw' && ui.drawing) {
      if (ui.drawing.coords.length >= 2 && ui.drawing.coords.length > (ui.drawing.appendTo ? (byId(ui.drawing.appendTo) || { coords: [] }).coords.length : 1)) finishDrawing();
      else ui.drawing = null;
    }
    ui.mode = mode;
    ui.paintStart = null;
    ui.hover = null;
    if (mode === 'draw') ui.hoverRoute = null;
    document.querySelectorAll('#modes button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    $('mode-detour').setAttribute('aria-pressed', String(mode === 'detour'));
    document.querySelectorAll('.pin-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === ui.pinType && mode === 'pin')));
    const wrap = map.getContainer().parentElement;
    wrap.classList.remove('mode-draw', 'mode-paint', 'mode-cut', 'mode-edit', 'mode-detour', 'mode-pin');
    wrap.classList.add('mode-' + mode);
    if (mode === 'draw' || mode === 'edit') map.doubleClickZoom.disable(); else map.doubleClickZoom.enable();
    needsRender = true;
    updateHint();
  }

  function setBrush(e) {
    ui.brush = e;
    document.querySelectorAll('.brush').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.e === e)));
    if (ui.mode !== 'paint') setMode('paint');
    needsRender = true;
    updateHint();
  }

  function updateHint() {
    const text = $('hint-text'), acts = $('hint-actions'), hint = $('hint');
    if (ui.editingPin) {
      const r = byId(ui.editingPin.routeId);
      const pin = r && r.pins[ui.editingPin.idx];
      if (pin) {
        text.textContent = PIN_PROMPT[pin.type] || 'Add a note:';
        acts.innerHTML = `<input type="text" id="pin-text-input" class="pin-text-input" value="${esc(pin.text || '')}" placeholder="${PIN_PLACEHOLDER[pin.type] || ''}" maxlength="60" autocomplete="off">` +
                         `<button type="button" data-act="pin-done" class="primary">Done</button>` +
                         `<button type="button" data-act="pin-remove">Remove</button>`;
        hint.classList.remove('idle');
        setTimeout(() => { const inp = $('pin-text-input'); if (inp) { inp.focus(); inp.select(); } }, 0);
        return;
      }
      ui.editingPin = null;
    }
    let msg = '', buttons = [];
    if (ui.mode === 'draw') {
      if (!ui.drawing || !ui.drawing.coords.length) msg = ui.drawing && ui.drawing.appendTo ? 'Click on the map to add points to the end of the route.' : 'Click on the map to start a route.';
      else {
        msg = 'Click to add points. Double-click or press Enter to finish.';
        buttons = [['Finish', 'finish', true], ['Undo point', 'undo-point'], ['Cancel', 'cancel']];
      }
    } else if (ui.mode === 'paint') {
      if (!state.routes.length) msg = 'Draw a route first.';
      else if (!ui.paintStart) msg = ui.brush === 'neutral'
        ? 'Resetting to neutral: click the route where the stretch starts.'
        : `Painting ${LABEL[ui.brush].toLowerCase()}: click the route where the stretch starts.`;
      else { msg = 'Now click where the stretch ends.'; buttons = [['Cancel', 'cancel']]; }
    } else if (ui.mode === 'cut') {
      if (!state.routes.length) msg = 'Draw a route first.';
      else if (!ui.paintStart) msg = 'Cutting: click where the part to remove starts. Clicks near an end snap to it.';
      else { msg = 'Now click where the part to remove ends.'; buttons = [['Cancel', 'cancel']]; }
    } else if (ui.mode === 'detour') {
      if (!state.routes.length) msg = 'Draw a route first.';
      else if (!ui.paintStart) msg = 'Mark detour: click the route where the unexpected stretch starts.';
      else { msg = 'Now click where the detour ends.'; buttons = [['Cancel', 'cancel']]; }
    } else if (ui.mode === 'pin') {
      if (!state.routes.length) msg = 'Draw a route first.';
      else msg = `Placing ${PIN_LABEL[ui.pinType].toLowerCase()}: click the route. Click an existing marker to remove it.`;
    } else {
      msg = active() ? 'Drag points to move them. Double-click a point to delete it. Delete removes the selected route.' : 'Click a route to select it.';
    }
    text.textContent = msg;
    acts.innerHTML = buttons.map(([label, act, primary]) => `<button type="button" data-act="${act}"${primary ? ' class="primary"' : ''}>${label}</button>`).join('');
    hint.classList.toggle('idle', !msg);
  }

  function linePreview(e, w, h, k) {
    // surprise has a tall upward spike with small downward dips — drop the
    // baseline so the spike has headroom and the dips fill the lower space
    const y0 = Math.round(h * (e === 'surprise' ? 0.81 : 0.73));
    return `<svg viewBox="0 0 ${w} ${h}" overflow="hidden" aria-hidden="true">${E.renderPoints([[3, y0], [w - 3, y0]], e, { scale: k, colour: E.EMOTIONS[e].hex })}</svg>`;
  }

  function renderBrushes() {
    $('brushes').innerHTML = ORDER.map((e, i) => `
      <button type="button" class="brush" id="brush-${e}" data-e="${e}" aria-pressed="${ui.brush === e}" style="--c:${E.EMOTIONS[e].hex}">
        ${linePreview(e, 96, 26, 1)}
        <span class="name">${LABEL[e]}</span>
        <kbd>${i < 9 ? i + 1 : 0}</kbd>
      </button>`).join('');
  }
  function renderPinButtons() {
    $('pin-types').innerHTML = PIN_ORDER.map((type) =>
      `<button type="button" class="pin-btn" data-type="${type}" aria-pressed="${ui.pinType === type && ui.mode === 'pin'}">
        <svg viewBox="${PIN_PREVIEW_VB[type]}" aria-hidden="true">${pinSymbolSVG(0, 0, type, 1)}</svg>
        <span>${PIN_LABEL[type]}</span>
      </button>`
    ).join('');
  }
  function setPinType(type) {
    ui.pinType = type;
    document.querySelectorAll('.pin-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === type)));
    if (ui.mode !== 'pin') setMode('pin');
    needsRender = true;
    updateHint();
  }

  const km = (m) => (m / 1000).toFixed(2);

  function openStatsDialog(r) {
    const { L } = metrics(r);
    const ps = pieces(r);
    const coverage = {};
    ORDER.forEach((e) => { coverage[e] = 0; });
    ps.forEach((p) => { coverage[p.e] += p.b - p.a; });
    const present = ORDER.filter((e) => coverage[e] > 1e-4);
    const paintedFrac = 1 - (coverage.neutral || 0);
    const pinCounts = {};
    PIN_ORDER.forEach((t) => { pinCounts[t] = 0; });
    (r.pins || []).forEach((p) => { if (pinCounts[p.type] !== undefined) pinCounts[p.type]++; });
    const usedPins = PIN_ORDER.filter((t) => pinCounts[t] > 0);

    const stripSpans = ps.map((p) =>
      `<span style="flex:${(p.b - p.a).toFixed(4)};background:${E.EMOTIONS[p.e].hex}" title="${LABEL[p.e]}"></span>`
    ).join('');

    const feelingRows = present.map((e) => {
      const pct = Math.round(coverage[e] * 100);
      const preview = linePreview(e, 64, 22, 1);
      return `<div class="stats-row">
        <div class="stats-row-preview">${preview}</div>
        <div class="stats-row-label" style="color:${e === 'neutral' ? 'var(--muted)' : E.EMOTIONS[e].hex}">${LABEL[e]}</div>
        <div class="stats-row-bar"><div class="stats-row-fill" style="width:${pct}%;background:${E.EMOTIONS[e].hex}"></div></div>
        <div class="stats-row-pct">${pct}%</div>
      </div>`;
    }).join('');

    const pinsSection = usedPins.length ? `<section class="stats-section">
      <h3 class="stats-h3">Points</h3>
      <div class="stats-pins-grid">${usedPins.map((t) =>
        `<div class="stats-pin-item">
          <svg viewBox="${PIN_PREVIEW_VB[t]}" aria-hidden="true">${pinSymbolSVG(0, 0, t, 1)}</svg>
          <span class="stats-pin-name">${PIN_LABEL[t]}</span>
          <span class="stats-pin-count">${pinCounts[t]}</span>
        </div>`).join('')}
      </div>
    </section>` : '';

    const detourCount = (r.detours || []).length;
    const paintedPct = Math.round(paintedFrac * 100);
    const pinCount = (r.pins || []).length;

    $('stats-content').innerHTML = `<h2 id="stats-h">${esc(r.name)}</h2>
      <p class="stats-meta">${km(L)} km · ${paintedPct}% painted${detourCount ? ` · ${detourCount} detour${detourCount > 1 ? 's' : ''}` : ''}${pinCount ? ` · ${pinCount} point${pinCount > 1 ? 's' : ''}` : ''}</p>
      <section class="stats-section">
        <h3 class="stats-h3">Feelings</h3>
        <div class="strip stats-strip" aria-hidden="true">${stripSpans}</div>
        <div class="stats-rows">${feelingRows}</div>
      </section>
      ${pinsSection}`;

    $('stats-dialog').showModal();
  }

  function renderPanel() {
    const list = $('routes');
    $('routes-empty').hidden = state.routes.length > 0;
    list.innerHTML = state.routes.map((r) => {
      const { L } = metrics(r);
      const isActive = r.id === state.activeId;
      const strip = pieces(r).map((p) => `<span style="flex:${(p.b - p.a).toFixed(4)};background:${E.EMOTIONS[p.e].hex}" title="${LABEL[p.e]}"></span>`).join('');
      const confirming = ui.confirmDelete === r.id;
      return `<li class="route${isActive ? ' active' : ''}" data-id="${r.id}">
        <div class="route-top">
          ${isActive
            ? `<input class="route-name" id="name-${r.id}" value="${esc(r.name)}" aria-label="Route name">`
            : `<button type="button" class="route-select" data-act="select">${esc(r.name)}</button>`}
          <button type="button" class="route-stats" data-act="stats" aria-label="Show stats for ${esc(r.name)}" title="Route statistics"><svg viewBox="0 0 14 12" aria-hidden="true" fill="currentColor"><rect x="1" y="6" width="3" height="6" rx="0.6"/><rect x="5.5" y="3" width="3" height="9" rx="0.6"/><rect x="10" y="0.5" width="3" height="11.5" rx="0.6"/></svg></button>
          <button type="button" class="route-delete${confirming ? ' confirming' : ''}" data-act="delete" aria-label="Delete ${esc(r.name)}">${confirming ? 'Delete?' : 'Delete'}</button>
        </div>
        <div class="route-sub">
          <div class="strip" aria-hidden="true">${strip}</div>
          <span class="route-meta">${km(L)} km · ${r.segs.length} painted${r.detours && r.detours.length ? ` · ${r.detours.length} detour${r.detours.length > 1 ? 's' : ''}` : ''}${r.pins && r.pins.length ? ` · ${r.pins.length} point${r.pins.length > 1 ? 's' : ''}` : ''}</span>
        </div>
        ${isActive ? `<div class="route-actions">
          <button type="button" class="btn-small" data-act="zoom">Zoom to</button>
          <button type="button" class="btn-small" data-act="extend">Extend</button>
          ${r.detours && r.detours.length ? `<button type="button" class="btn-small" data-act="clear-detours">Clear detours</button>` : ''}
        </div>` : ''}
      </li>`;
    }).join('');

    updateHint();
  }

  function bindPanel() {
    renderBrushes();
    renderPinButtons();

    $('modes').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) setMode(b.dataset.mode);
    });
    $('brushes').addEventListener('click', (e) => {
      const b = e.target.closest('.brush');
      if (b) setBrush(b.dataset.e);
    });
    $('mode-detour').addEventListener('click', () => setMode('detour'));
    $('pin-types').addEventListener('click', (e) => {
      const b = e.target.closest('.pin-btn');
      if (b) setPinType(b.dataset.type);
    });
    $('new-route').addEventListener('click', () => startDrawing(null));

    $('routes').addEventListener('mouseover', (e) => {
      const li = e.target.closest('.route');
      setHoverRoute(li ? li.dataset.id : null);
    });
    $('routes').addEventListener('mouseleave', () => setHoverRoute(null));

    $('routes').addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      const li = e.target.closest('.route');
      if (!li) return;
      const r = byId(li.dataset.id);
      const act = b ? b.dataset.act : null;
      if (act !== 'delete') ui.confirmDelete = null;
      if (act === 'select') { state.activeId = r.id; ui.paintStart = null; needsRender = true; renderPanel(); save(); }
      else if (act === 'zoom') fitRoute(r);
      else if (act === 'extend') startDrawing(r.id);
      else if (act === 'clear-detours') { if (r.detours && r.detours.length) { pushUndo(); r.detours = []; commit(); } }
      else if (act === 'stats') openStatsDialog(r);
      else if (act === 'delete') {
        if (ui.confirmDelete !== r.id) { ui.confirmDelete = r.id; renderPanel(); return; }
        deleteRoute(r.id);
      }
      else if (ui.confirmDelete) { ui.confirmDelete = null; renderPanel(); }
    });
    $('routes').addEventListener('change', (e) => {
      if (!e.target.classList.contains('route-name')) return;
      const r = active();
      const name = e.target.value.trim();
      if (r && name && name !== r.name) { pushUndo(); r.name = name; commit(); }
    });

    $('hint-actions').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.act === 'finish') finishDrawing();
      if (b.dataset.act === 'undo-point') { if (ui.drawing) { ui.drawing.coords.pop(); changed(); updateHint(); } }
      if (b.dataset.act === 'cancel') cancelAction();
      if (b.dataset.act === 'pin-done') savePinText();
      if (b.dataset.act === 'pin-remove') {
        if (ui.editingPin) {
          const r = byId(ui.editingPin.routeId);
          if (r) { pushUndo(); r.pins.splice(ui.editingPin.idx, 1); }
          ui.editingPin = null;
          commit(); updateHint();
        }
      }
    });
    $('hint-actions').addEventListener('keydown', (e) => {
      if (e.target.id === 'pin-text-input' && e.key === 'Enter') { e.preventDefault(); savePinText(); }
    });

    $('undo').addEventListener('click', undo);
    $('submit-to-gallery').addEventListener('click', openSubmitDialog);
    $('submit-go').addEventListener('click', submitToGallery);
    $('submit-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitToGallery(); } });
    $('gallery-refresh').addEventListener('click', loadGallery);
    $('gallery-list').addEventListener('click', (e) => {
      const del = e.target.closest('[data-del]');
      if (del) { deleteGalleryEntry(del.dataset.del); return; }
      if (galleryConfirm) { galleryConfirm = null; renderGallery(); }
      const btn = e.target.closest('.gallery-entry');
      if (btn) openGalleryEntry(btn.dataset.id);
    });
    $('gallery-manage').addEventListener('click', openManageDialog);
    $('manage-go').addEventListener('click', unlockGallery);
    $('manage-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); unlockGallery(); } });
    $('share-routes').addEventListener('click', openShareDialog);
    $('share-name').addEventListener('input', generateShareURL);
    $('share-copy-btn').addEventListener('click', () => {
      const url = $('share-url').value;
      if (!url) return;
      navigator.clipboard.writeText(url).then(() => {
        $('share-copy-btn').textContent = 'Copied!';
        setTimeout(() => { $('share-copy-btn').textContent = 'Copy link'; }, 2000);
      }).catch(() => { $('share-url').select(); toast('Press Ctrl+C to copy.'); });
    });
    $('incoming-replace').addEventListener('click', () => { $('incoming-dialog').close(); loadIncoming(false); });
    $('incoming-merge').addEventListener('click', () => { $('incoming-dialog').close(); loadIncoming(true); });
    $('export-geojson').addEventListener('click', exportGeoJSON);
    $('import-geojson').addEventListener('change', importGeoJSON);
    $('import-gpx').addEventListener('change', importGPX);
    $('fan-routes').addEventListener('change', (e) => {
      state.settings.fanRoutes = e.target.checked;
      laneCache = null;
      needsRender = true;
      save();
    });

    $('export-svg').addEventListener('click', exportSVG);
    $('export-image').addEventListener('click', openExportDialog);
    $('export-form').addEventListener('submit', onExportSubmit);
    $('exp-scale').addEventListener('change', updateExportSize);
    let allTimer = 0;
    $('delete-all').addEventListener('click', () => {
      const btn = $('delete-all');
      if (!state.routes.length) { toast('There are no routes to delete.'); return; }
      if (!ui.confirmDeleteAll) {
        ui.confirmDeleteAll = true;
        btn.textContent = `Delete all ${state.routes.length}?`;
        btn.classList.add('primary');
        clearTimeout(allTimer);
        allTimer = setTimeout(() => { ui.confirmDeleteAll = false; btn.textContent = 'Delete all routes'; btn.classList.remove('primary'); }, 4000);
        return;
      }
      clearTimeout(allTimer);
      pushUndo();
      const n = state.routes.length;
      state.routes = []; state.activeId = null; ui.paintStart = null; ui.confirmDeleteAll = false;
      btn.textContent = 'Delete all routes'; btn.classList.remove('primary');
      toast(`${n} route${n > 1 ? 's' : ''} deleted. Undo brings them back.`);
      commit();
    });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      if ($('export-dialog').open || $('share-dialog').open || $('incoming-dialog').open || $('submit-dialog').open || $('manage-dialog').open || $('stats-dialog').open) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'd') setMode('draw');
      else if (key === 'p') setMode('paint');
      else if (key === 'e') setMode('edit');
      else if (key === 'c') setMode('cut');
      else if ((key === 'delete' || (key === 'backspace' && ui.mode === 'edit')) && !ui.drawing && active()) { e.preventDefault(); deleteRoute(state.activeId); }
      else if (/^[1-9]$/.test(key) && +key - 1 < ORDER.length) setBrush(ORDER[+key - 1]);
      else if (key === '0' && ORDER.length > 9) setBrush(ORDER[9]);
      else if (key === 'enter' && ui.drawing) finishDrawing();
      else if (key === 'escape') cancelAction();
      else if (key === 'backspace' && ui.drawing && ui.drawing.coords.length) { e.preventDefault(); ui.drawing.coords.pop(); changed(); updateHint(); }
    });

    loadGallery();
  }

  // ------------------------------------------------------------ data i/o
  function stamp() {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  }
  function download(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function exportGeoJSON() {
    if (!state.routes.length) { toast('There are no routes to export yet.'); return; }
    const features = [];
    for (const r of state.routes) {
      const { L } = metrics(r);
      const all = pieces(r);
      const segProps = (p) => ({
        emotion: p.e,
        from: +p.a.toFixed(6), to: +p.b.toFixed(6),
        from_m: Math.round(p.a * L), to_m: Math.round(p.b * L)
      });
      const detourProps = (d) => ({ from: +d.a.toFixed(6), to: +d.b.toFixed(6), from_m: Math.round(d.a * L), to_m: Math.round(d.b * L) });
      const pinProps = (p) => ({ type: p.type, at: +p.f.toFixed(6), at_m: Math.round(p.f * L) });
      features.push({
        type: 'Feature',
        properties: { kind: 'route', id: r.id, name: r.name, length_m: Math.round(L), segments: all.map(segProps), detours: (r.detours || []).map(detourProps), pins: (r.pins || []).map(pinProps) },
        geometry: { type: 'LineString', coordinates: r.coords.map((c) => [+c[0].toFixed(7), +c[1].toFixed(7)]) }
      });
      all.forEach((p, i) => features.push({
        type: 'Feature',
        properties: Object.assign({ kind: 'segment', route_id: r.id, route_name: r.name, order: i }, segProps(p)),
        geometry: { type: 'LineString', coordinates: sliceCoords(r, p.a, p.b).map((c) => [+c[0].toFixed(7), +c[1].toFixed(7)]) }
      }));
    }
    const fc = { type: 'FeatureCollection', features };
    download(`affect-routes-${stamp()}.geojson`, new Blob([JSON.stringify(fc, null, 1)], { type: 'application/geo+json' }));
    toast('GeoJSON exported: one feature per route plus one per stretch.');
  }

  function importGeoJSON(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    file.text().then((txt) => {
      let data;
      try { data = JSON.parse(txt); } catch (err) { toast('That file is not valid JSON.'); return; }
      const feats = data.type === 'FeatureCollection' ? data.features : data.type === 'Feature' ? [data] : [{ type: 'Feature', properties: {}, geometry: data }];
      const added = [];
      for (const f of feats || []) {
        if (!f || !f.geometry) continue;
        const props = f.properties || {};
        if (props.kind === 'segment') continue;
        const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates]
          : f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [];
        lines.forEach((coords, j) => {
          if (!Array.isArray(coords) || coords.length < 2) return;
          const r = {
            id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            name: (props.name || file.name.replace(/\.[^.]+$/, '')) + (lines.length > 1 ? ` (${j + 1})` : ''),
            coords: coords.map((c) => [+c[0], +c[1]]),
            segs: [], detours: [], pins: []
          };
          const L = r.coords.reduce((s, c, i) => (i ? s + hav(r.coords[i - 1], c) : 0), 0);
          (Array.isArray(props.segments) ? props.segments : []).forEach((s) => {
            const e2 = ORDER.includes(s.emotion) ? s.emotion : null;
            if (!e2) return;
            const a = s.from != null ? +s.from : L ? +s.from_m / L : 0;
            const b = s.to != null ? +s.to : L ? +s.to_m / L : 0;
            if (b > a) applyRange(r, Math.max(0, a), Math.min(1, b), e2);
          });
          (Array.isArray(props.detours) ? props.detours : []).forEach((d) => {
            const a = d.from != null ? +d.from : L ? +d.from_m / L : 0;
            const b = d.to != null ? +d.to : L ? +d.to_m / L : 0;
            if (b > a) applyDetour(r, Math.max(0, a), Math.min(1, b));
          });
          (Array.isArray(props.pins) ? props.pins : []).forEach((p) => {
            if (!PIN_ORDER.includes(p.type)) return;
            const f = p.at != null ? +p.at : L ? +p.at_m / L : 0;
            if (f >= 0 && f <= 1) r.pins.push({ f, type: p.type });
          });
          r.pins.sort((a, b) => a.f - b.f);
          added.push(r);
        });
      }
      if (!added.length) { toast('No lines found in that file.'); return; }
      addImported(added);
    });
  }

  // GPX tracks (<trk>/<trkseg>/<trkpt>) and routes (<rte>/<rtept>); each track segment becomes a route.
  function importGPX(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    file.text().then((txt) => {
      const doc = new DOMParser().parseFromString(txt, 'application/xml');
      if (doc.getElementsByTagName('parsererror').length) { toast('That file is not valid GPX.'); return; }
      const all = (el, tag) => [...el.getElementsByTagNameNS('*', tag)];
      const nameOf = (el) => {
        const n = [...el.children].find((c) => c.localName === 'name');
        return (n && n.textContent.trim()) || file.name.replace(/\.[^.]+$/, '');
      };
      const toCoords = (pts) => simplify(pts.map((p) => [parseFloat(p.getAttribute('lon')), parseFloat(p.getAttribute('lat'))])
        .filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180));
      const lines = [];
      all(doc, 'trk').forEach((trk) => {
        const segs = all(trk, 'trkseg').map((s) => toCoords(all(s, 'trkpt'))).filter((c) => c.length >= 2);
        segs.forEach((coords, j) => lines.push({ name: nameOf(trk) + (segs.length > 1 ? ` (${j + 1})` : ''), coords }));
      });
      all(doc, 'rte').forEach((rte) => lines.push({ name: nameOf(rte), coords: toCoords(all(rte, 'rtept')) }));
      const added = lines.filter((l) => l.coords.length >= 2).map((l) => ({
        id: newId(), name: l.name, coords: l.coords, segs: [], detours: [], pins: []
      }));
      if (!added.length) { toast('No tracks or routes found in that GPX file.'); return; }
      addImported(added);
    });
  }

  // Cleans a GPS recording: averages out jitter over ±SMOOTH_M metres along the track, then
  // Douglas–Peucker keeps only points that bend the line by more than TOL_M metres.
  const SMOOTH_M = 12, TOL_M = 5;
  function simplify(coords) {
    const pts = coords.filter((c, i) => !i || c[0] !== coords[i - 1][0] || c[1] !== coords[i - 1][1]);
    if (pts.length < 3) return pts;
    const cosLat = Math.cos(pts[0][1] * Math.PI / 180);
    const raw = pts.map(([lng, lat]) => [lng * 111320 * cosLat, lat * 110540]);
    const along = [0];
    for (let i = 1; i < raw.length; i++) along.push(along[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
    const xy = raw.map((p, i) => {
      if (i === 0 || i === raw.length - 1) return p;
      let sx = 0, sy = 0, n = 0;
      for (let j = i; j >= 0 && along[i] - along[j] <= SMOOTH_M; j--) { sx += raw[j][0]; sy += raw[j][1]; n++; }
      for (let j = i + 1; j < raw.length && along[j] - along[i] <= SMOOTH_M; j++) { sx += raw[j][0]; sy += raw[j][1]; n++; }
      return [sx / n, sy / n];
    });
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const [x1, y1] = xy[a], [x2, y2] = xy[b];
      const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
      let far = -1, farD = TOL_M;
      for (let i = a + 1; i < b; i++) {
        const t = len2 ? Math.max(0, Math.min(1, ((xy[i][0] - x1) * dx + (xy[i][1] - y1) * dy) / len2)) : 0;
        const d = Math.hypot(xy[i][0] - (x1 + dx * t), xy[i][1] - (y1 + dy * t));
        if (d > farD) { far = i; farD = d; }
      }
      if (far > 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
    }
    return xy.filter((_, i) => keep[i]).map(([x, y]) => [x / (111320 * cosLat), y / 110540]);
  }

  function addImported(added) {
    pushUndo();
    state.routes.push(...added);
    state.activeId = added[0].id;
    commit();
    const b = new maplibregl.LngLatBounds();
    added.forEach((r) => r.coords.forEach((c) => b.extend(c)));
    map.fitBounds(b, { padding: 80, maxZoom: 17 });
    toast(`Imported ${added.length} route${added.length > 1 ? 's' : ''}.`);
  }

  // ---------------------------------------------------------------- sharing
  function uint8ToB64(arr) {
    let s = '';
    for (let i = 0; i < arr.length; i += 8192)
      s += String.fromCharCode(...arr.subarray(i, Math.min(arr.length, i + 8192)));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function encodeShare(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    const cs = new CompressionStream('deflate-raw');
    const w = cs.writable.getWriter();
    w.write(bytes); w.close();
    return uint8ToB64(new Uint8Array(await new Response(cs.readable).arrayBuffer()));
  }

  async function decodeShare(b64) {
    const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const ds = new DecompressionStream('deflate-raw');
    const w = ds.writable.getWriter();
    w.write(bytes); w.close();
    return JSON.parse(await new Response(ds.readable).text());
  }

  function openShareDialog() {
    $('share-name').value = '';
    $('share-url').value = '';
    $('share-url-note').textContent = '';
    $('share-copy-btn').textContent = 'Copy link';
    $('share-dialog').showModal();
    generateShareURL();
  }

  async function generateShareURL() {
    const name = $('share-name').value.trim() || 'Shared routes';
    try {
      const encoded = await encodeShare({ name, routes: state.routes.map(plain) });
      const url = location.href.replace(/#.*$/, '') + '#s=' + encoded;
      $('share-url').value = url;
      $('share-url-note').textContent = url.length > 8000
        ? `Note: long link (${url.length} chars). If it breaks in email, use Export GeoJSON instead.` : '';
    } catch (e) {
      $('share-url').value = '';
      $('share-url-note').textContent = 'Could not generate link: ' + e.message;
    }
  }

  async function checkShareHash() {
    const hash = location.hash;
    if (!hash.startsWith('#s=')) return;
    history.replaceState(null, '', location.pathname + location.search);
    try {
      const data = await decodeShare(hash.slice(3));
      if (!data || !Array.isArray(data.routes) || !data.routes.length) return;
      $('incoming-name').textContent = data.name || 'Shared routes';
      $('incoming-count').textContent = data.routes.length + ' route' + (data.routes.length !== 1 ? 's' : '');
      $('incoming-payload').value = JSON.stringify(data.routes);
      $('incoming-dialog').showModal();
    } catch (e) {
      toast('Could not read shared link.');
    }
  }

  function loadIncoming(merge) {
    let routes;
    try { routes = JSON.parse($('incoming-payload').value); } catch { return; }
    const loaded = routes
      .filter((r) => Array.isArray(r.coords) && r.coords.length >= 2)
      .map((r) => ({
        id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name: r.name || 'Route',
        coords: r.coords.map((c) => [+c[0], +c[1]]),
        segs: Array.isArray(r.segs) ? r.segs : [],
        detours: Array.isArray(r.detours) ? r.detours : [],
        pins: Array.isArray(r.pins) ? r.pins : []
      }));
    if (!loaded.length) { toast('No valid routes found.'); return; }
    pushUndo();
    if (!merge) state.routes = [];
    state.routes.push(...loaded);
    state.activeId = loaded[0].id;
    commit();
    const b = new maplibregl.LngLatBounds();
    loaded.forEach((r) => r.coords.forEach((c) => b.extend(c)));
    map.fitBounds(b, { padding: 80, maxZoom: 17 });
    toast('Loaded ' + loaded.length + ' route' + (loaded.length !== 1 ? 's' : '') + '.');
  }

  // ---------------------------------------------------------------- gallery
  let galleryEntries = [];

  function fmtDate(iso) {
    try { return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); }
    catch { return ''; }
  }

  async function loadGallery() {
    $('gallery-empty').textContent = 'Loading…';
    $('gallery-empty').hidden = false;
    $('gallery-list').innerHTML = '';
    try {
      const res = await fetch(API);
      if (!res.ok) throw new Error('Server error ' + res.status);
      galleryEntries = await res.json();
      renderGallery();
    } catch (e) {
      $('gallery-empty').textContent = 'Could not load gallery.';
    }
  }

  function renderGallery() {
    const list = $('gallery-list'), empty = $('gallery-empty');
    if (!galleryEntries.length) {
      empty.textContent = 'No routes submitted yet.';
      empty.hidden = false;
      list.innerHTML = '';
      return;
    }
    empty.hidden = true;
    list.innerHTML = [...galleryEntries].reverse().map((e) => {
      const confirming = galleryConfirm === e.id;
      const del = adminPassword
        ? `<button type="button" class="route-delete${confirming ? ' confirming' : ''}" data-del="${esc(e.id)}" aria-label="Delete ${esc(e.name)} from the gallery">${confirming ? 'Delete?' : 'Delete'}</button>`
        : '';
      return `<li><button type="button" class="gallery-entry" data-id="${esc(e.id)}">
        <span class="gallery-name">${esc(e.name)}</span>
        <span class="gallery-meta">${e.routeCount} route${e.routeCount !== 1 ? 's' : ''} · ${fmtDate(e.submittedAt)}</span>
      </button>${del}</li>`;
    }).join('');
  }

  // ------------------------------------------------------ gallery admin
  let adminPassword = null;  // kept in memory only: reloading the page locks it again
  let galleryConfirm = null; // id of the entry whose Delete was clicked once

  async function adminRequest(action, body) {
    const res = await fetch(`${API}?action=${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      const err = new Error(data.error || 'Server error ' + res.status);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function setManaging(password) {
    adminPassword = password;
    galleryConfirm = null;
    $('gallery-manage').setAttribute('aria-pressed', String(!!password));
    $('gallery-manage').textContent = password ? 'Done' : 'Manage';
    renderGallery();
  }

  function openManageDialog() {
    if (adminPassword) { setManaging(null); return; }
    $('manage-password').value = '';
    $('manage-status').textContent = '';
    $('manage-go').disabled = false;
    $('manage-dialog').showModal();
    setTimeout(() => $('manage-password').focus(), 50);
  }

  async function unlockGallery() {
    const password = $('manage-password').value;
    if (!password) { $('manage-password').focus(); return; }
    $('manage-go').disabled = true;
    $('manage-status').textContent = 'Checking…';
    try {
      await adminRequest('check', { password });
      $('manage-dialog').close();
      setManaging(password);
      toast('Gallery unlocked. Delete buttons are shown next to each submission.');
    } catch (e) {
      $('manage-status').textContent = e.message;
      $('manage-go').disabled = false;
      $('manage-password').select();
    }
  }

  async function deleteGalleryEntry(id) {
    if (galleryConfirm !== id) { galleryConfirm = id; renderGallery(); return; }
    const entry = galleryEntries.find((e) => e.id === id);
    galleryConfirm = null;
    try {
      await adminRequest('delete', { password: adminPassword, id });
      galleryEntries = galleryEntries.filter((e) => e.id !== id);
      renderGallery();
      toast(`"${entry ? entry.name : 'Submission'}" was deleted from the gallery.`);
    } catch (e) {
      if (e.status === 403) setManaging(null);
      if (e.status === 404) loadGallery();
      else renderGallery();
      toast('Could not delete: ' + e.message);
    }
  }

  function openGalleryEntry(id) {
    const entry = galleryEntries.find((e) => e.id === id);
    if (!entry) return;
    $('incoming-name').textContent = entry.name;
    $('incoming-count').textContent = entry.routeCount + ' route' + (entry.routeCount !== 1 ? 's' : '');
    $('incoming-payload').value = JSON.stringify(entry.routes);
    $('incoming-dialog').showModal();
  }

  function openSubmitDialog() {
    if (!state.routes.length) { toast('Draw some routes first.'); return; }
    $('submit-name').value = '';
    $('submit-status').textContent = '';
    $('submit-info').textContent = `This will publish your ${state.routes.length} route${state.routes.length !== 1 ? 's' : ''} to the gallery for everyone to see.`;
    $('submit-go').disabled = false;
    $('submit-go').textContent = 'Submit';
    $('submit-dialog').showModal();
    setTimeout(() => $('submit-name').focus(), 50);
  }

  async function submitToGallery() {
    const name = $('submit-name').value.trim();
    if (!name) { $('submit-name').focus(); return; }
    $('submit-go').disabled = true;
    $('submit-go').textContent = 'Submitting…';
    $('submit-status').textContent = '';
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, routes: state.routes.map(plain) })
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Server error ' + res.status);
      $('submit-dialog').close();
      $('submit-done-dialog').showModal();
      loadGallery();
    } catch (e) {
      $('submit-status').textContent = 'Error: ' + e.message;
      $('submit-go').disabled = false;
      $('submit-go').textContent = 'Submit';
    }
  }

  function svgDocument() {
    const c = map.getContainer();
    const w = c.clientWidth, h = c.clientHeight;
    return {
      w, h,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${routeMarkup(null, true)}</svg>`
    };
  }
  function exportSVG() {
    if (!state.routes.length) { toast('There are no routes to export yet.'); return; }
    download(`affect-routes-${stamp()}.svg`, new Blob([svgDocument().svg], { type: 'image/svg+xml' }));
    toast('SVG exported with the lines as they sit in the current view.');
  }
  // ------------------------------------------------------------ image export
  function usedFeelings() {
    const used = new Set();
    state.routes.forEach((r) => pieces(r).forEach((p) => used.add(p.e)));
    return ORDER.filter((e) => used.has(e));
  }
  function updateExportSize() {
    const c = map.getContainer(), S = +$('exp-scale').value;
    $('exp-size').textContent = `${Math.round(c.clientWidth * S)} × ${Math.round(c.clientHeight * S)} px`;
  }
  function openExportDialog() {
    if (!state.routes.length) { toast('Draw a route first, then export the map as an image.'); return; }
    updateExportSize();
    $('export-dialog').showModal();
  }
  function onExportSubmit(e) {
    const submitter = e.submitter;
    if (!submitter || submitter.value !== 'export') return; // Cancel closes the dialog
    exportImage({
      title: $('exp-title').value.trim(),
      legend: $('exp-legend').checked,
      basemap: $('exp-basemap').checked,
      scale: +$('exp-scale').value,
      format: $('exp-format').value
    });
  }
  const loadSvg = (svg) => new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('svg'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
  const waitIdle = () => new Promise((res) => {
    let done = false;
    const fin = () => { if (!done) { done = true; res(); } };
    map.once('idle', fin);
    setTimeout(fin, 10000);
    map.triggerRepaint();
  });
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h);
  }

  async function exportImage(o) {
    const c = map.getContainer();
    const w = c.clientWidth, h = c.clientHeight, S = o.scale;
    const W = Math.round(w * S), H = Math.round(h * S);
    toast('Preparing the image…');
    try {
      await Promise.all([
        document.fonts.load('300 22px "Comic Neue"'),
        document.fonts.load('700 12px "Comic Neue"'),
        document.fonts.load('italic 400 12px "Comic Neue"')
      ]);
    } catch (err) { /* system fonts are fine */ }

    const out = document.createElement('canvas');
    out.width = W; out.height = H;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);

    // basemap, rendered at the export resolution
    if (o.basemap) {
      const prev = map.getPixelRatio ? map.getPixelRatio() : null;
      try {
        if (map.setPixelRatio && prev !== S) map.setPixelRatio(S);
        await waitIdle();
        ctx.drawImage(map.getCanvas(), 0, 0, W, H);
      } catch (err) {
        toast('The basemap could not be copied, so the image has a plain background.');
      } finally {
        if (map.setPixelRatio && prev != null && prev !== S) map.setPixelRatio(prev);
      }
      if (veilAlpha() > 0) {
        ctx.fillStyle = `rgba(${VEIL_COLOUR}, ${veilAlpha()})`;
        ctx.fillRect(0, 0, W, H);
      }
    }

    // routes (vector SVG scaled up, so lines stay crisp)
    const routes = await loadSvg(svgDocument().svg).catch(() => null);
    if (routes) ctx.drawImage(routes, 0, 0, W, H);

    const m = 16;
    const setFont = (weight, size, family) => { ctx.font = `${weight} ${size * S}px ${family}`; };
    const HAND = '"Comic Neue", "Comic Sans MS", cursive, sans-serif';
    // note card: white, thin ink border, offset pencil shadow
    const card = (x, y, cw, ch) => {
      ctx.fillStyle = 'rgba(0,0,0,.1)';
      roundRect(ctx, x + 4 * S, y + 4 * S, cw, ch, 6 * S); ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      roundRect(ctx, x, y, cw, ch, 6 * S); ctx.fill();
      ctx.strokeStyle = '#555555'; ctx.lineWidth = S;
      roundRect(ctx, x, y, cw, ch, 6 * S); ctx.stroke();
    };

    // title block
    if (o.title) {
      const total = state.routes.reduce((sum, r) => sum + metrics(r).L, 0);
      const date = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
      const sub = `${date} · ${state.routes.length} route${state.routes.length > 1 ? 's' : ''} · ${km(total)} km`;
      setFont(300, 24, HAND);
      const tw = ctx.measureText(o.title).width;
      setFont('italic 400', 13, HAND);
      const sw = ctx.measureText(sub).width;
      const bw = Math.min(W - 2 * m * S, Math.max(tw, sw) + 28 * S), bh = 68 * S;
      card(m * S, m * S, bw, bh);
      ctx.fillStyle = '#000000';
      setFont(300, 24, HAND);
      ctx.fillText(o.title, (m + 14) * S, (m + 33) * S, bw - 28 * S);
      ctx.fillStyle = '#6C757D';
      setFont('italic 400', 13, HAND);
      ctx.fillText(sub, (m + 14) * S, (m + 54) * S, bw - 28 * S);
    }

    // legend (only the feelings used on the map)
    const feelings = o.legend ? usedFeelings() : [];
    if (feelings.length) {
      const row = 22, sample = 56, pad = 12;
      setFont(700, 13, HAND);
      const lw = Math.max(...feelings.map((f) => ctx.measureText(LABEL[f]).width / S));
      const bw = pad * 2 + sample + 10 + lw, bh = pad + 18 + feelings.length * row + 6;
      const bx = m, by = h - m - 26 - bh;
      card(bx * S, by * S, bw * S, bh * S);
      ctx.fillStyle = '#505050';
      setFont(700, 13, HAND);
      ctx.fillText('Feelings', (bx + pad) * S, (by + pad + 9) * S);
      let lines = '';
      feelings.forEach((f, i) => {
        const y = by + pad + 18 + i * row + row / 2;
        lines += E.renderPoints([[bx + pad, y], [bx + pad + sample, y]], f, lineOpts(f, null));
        ctx.fillStyle = f === 'neutral' ? '#6C757D' : E.EMOTIONS[f].hex;
        setFont(700, 13, HAND);
        ctx.fillText(LABEL[f], (bx + pad + sample + 10) * S, (y + 4) * S);
      });
      const legendImg = await loadSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${lines}</svg>`).catch(() => null);
      if (legendImg) ctx.drawImage(legendImg, 0, 0, W, H);
    }

    // attribution
    setFont(400, 11, HAND);
    const attrib = document.querySelector('.maplibregl-ctrl-attrib-inner');
    const credit = o.basemap ? ((attrib ? attrib.textContent : '').replace(/\s+/g, ' ').trim() || '© OpenStreetMap contributors') : 'Affect Routes';
    const cw = ctx.measureText(credit).width;
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillRect(W - cw - 12 * S, H - 20 * S, cw + 12 * S, 20 * S);
    ctx.fillStyle = '#333333';
    ctx.fillText(credit, W - cw - 6 * S, H - 6 * S);

    const type = o.format === 'jpeg' ? 'image/jpeg' : 'image/png';
    try {
      out.toBlob((blob) => {
        if (!blob) { toast('The image could not be created. Try a lower resolution.'); return; }
        download(`affect-routes-${stamp()}.${o.format === 'jpeg' ? 'jpg' : 'png'}`, blob);
        toast(`Image exported (${W} × ${H} px).`);
      }, type, 0.92);
    } catch (err) {
      toast('The browser blocked reading the map tiles. Try Export SVG instead.');
    }
  }

  // ---------------------------------------------------------------- toast
  let toastTimer = 0;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4200);
  }

  // --------------------------------------------------------- address search
  (function initSearch() {
    const input = $('search-input');
    const clearBtn = $('search-clear');
    const resultsList = $('search-results');
    let debounceTimer = 0;
    let searchMarker = null;

    function removePinMarker() {
      if (searchMarker) { searchMarker.remove(); searchMarker = null; }
    }

    function closeResults() {
      resultsList.hidden = true;
      resultsList.innerHTML = '';
      input.setAttribute('aria-expanded', 'false');
    }

    function showResults(items) {
      resultsList.innerHTML = '';
      if (!items.length) {
        const li = document.createElement('li');
        li.className = 'search-spinner';
        li.textContent = 'No results found.';
        resultsList.appendChild(li);
      } else {
        items.forEach((item, i) => {
          const li = document.createElement('li');
          li.setAttribute('role', 'option');
          li.setAttribute('aria-selected', 'false');
          const name = item.name || item.display_name.split(',')[0];
          const sub = item.display_name.replace(name + ', ', '');
          li.innerHTML = `<span class="sr-main">${esc(name)}</span><span class="sr-sub">${esc(sub)}</span>`;
          li.addEventListener('mousedown', (e) => {
            e.preventDefault();
            selectResult(item, name);
          });
          if (i === 0) li.setAttribute('aria-selected', 'true');
          resultsList.appendChild(li);
        });
      }
      resultsList.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    }

    function selectResult(item, label) {
      input.value = label || item.display_name.split(',')[0];
      clearBtn.hidden = false;
      closeResults();
      removePinMarker();
      const lng = parseFloat(item.lon), lat = parseFloat(item.lat);
      map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 15), duration: 800 });
      const el = document.createElement('div');
      el.className = 'search-pin';
      el.innerHTML = `<svg viewBox="0 0 24 32" fill="none" xmlns="http://www.w3.org/2000/svg" width="24" height="32">
        <path d="M12 1C7.03 1 3 5.03 3 10c0 6.75 9 21 9 21s9-14.25 9-21c0-4.97-4.03-9-9-9z" fill="#555555" stroke="#FFFFFF" stroke-width="1.5"/>
        <circle cx="12" cy="10" r="3.5" fill="#FFFFFF"/>
      </svg>`;
      el.style.cssText = 'cursor:default;';
      searchMarker = new maplibregl.Marker({ element: el, anchor: 'bottom' })
        .setLngLat([lng, lat])
        .addTo(map);
    }

    async function doSearch(q) {
      resultsList.innerHTML = '<li class="search-spinner">Searching…</li>';
      resultsList.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      try {
        const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=5&addressdetails=0`;
        const res = await fetch(url, { headers: { 'Accept-Language': 'en' } });
        if (!res.ok) throw new Error('network');
        const data = await res.json();
        showResults(data);
      } catch (e) {
        resultsList.innerHTML = '<li class="search-spinner">Search unavailable.</li>';
      }
    }

    input.addEventListener('input', () => {
      const q = input.value.trim();
      clearBtn.hidden = !q;
      if (!q) { closeResults(); removePinMarker(); return; }
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => doSearch(q), 320);
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeResults(); input.blur(); }
      if (e.key === 'Enter') {
        const sel = resultsList.querySelector('[aria-selected="true"]');
        if (sel) sel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      }
    });

    clearBtn.addEventListener('click', () => {
      input.value = '';
      clearBtn.hidden = true;
      closeResults();
      removePinMarker();
      input.focus();
    });

    document.addEventListener('click', (e) => {
      if (!$('search-box').contains(e.target)) closeResults();
    });
  })();

  init();
})();
