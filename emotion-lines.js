/*!
 * EmotionLines — path-following line symbols for the basic emotions
 * (happiness, sadness, fear, anger, tired) plus neutral.
 *
 * Turns any SVG <path> (e.g. a relation edge in a web map) into an emotion
 * line. Works static (print/export) or animated (web).
 *
 *   const sym = EmotionLines.attach(pathEl, 'anger', { scale: 1 });
 *   EmotionLines.play();            // animate all attached symbols
 *   EmotionLines.pause();           // freeze (static rendering)
 *   sym.set({ emotion: 'fear' });   // change later
 *   sym.detach();                   // restore the original path
 *   EmotionLines.toSVG(pathEl, 'sadness')  // static SVG markup, hex colours
 *   EmotionLines.renderPoints([[x, y], …], 'anger', { scale, time })  // from screen points
 *
 * Route-safe: every pattern stays within about ±4 px of the route at scale 1
 * (spikes ±6.5) and always moves forward, so the route geometry stays readable.
 *
 * Colours are read from CSS custom properties (--happiness, --sadness, …)
 * when present, otherwise the hex defaults below are used.
 */
(function (global) {
  'use strict';

  const EMOTIONS = {
    happiness: { label: 'Happiness', hex: '#D99A00' },
    sadness:   { label: 'Sadness',   hex: '#4A6A8C' },
    fear:      { label: 'Fear',      hex: '#4E3B78' },
    anger:     { label: 'Anger',     hex: '#D1352B' },
    surprise:  { label: 'Surprise',  hex: '#1C9E8A' },
    disgust:   { label: 'Disgust',   hex: '#7A8B35' },
    tired:     { label: 'Tired',     hex: '#7B5030' },
    neutral:   { label: 'Neutral',   hex: '#7D857F' },
    stressed:  { label: 'Stressed',  hex: '#CC4F14' },
    lost:      { label: 'Lost',      hex: '#6088A4' }
  };

  const NS = 'http://www.w3.org/2000/svg';
  const f = (n) => (Math.round(n * 10) / 10).toString();

  // ---------- deterministic randomness ----------
  function hash(a, b) {
    let h = (a * 374761393 + b * 668265263) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296; // 0..1
  }
  // smooth 1D value noise, returns -1..1
  function noise(x, seed) {
    const i = Math.floor(x), u = x - i;
    const w = u * u * (3 - 2 * u);
    const a = hash(i, seed) * 2 - 1, b = hash(i + 1, seed) * 2 - 1;
    return a + (b - a) * w;
  }
  const smooth = (e0, e1, x) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  // ---------- geometry ----------
  const STEP = 1.5;
  function sample(pathEl) {
    const L = pathEl.getTotalLength();
    const n = Math.max(2, Math.ceil(L / STEP));
    const pts = [];
    let ny = 0;
    for (let i = 0; i <= n; i++) {
      const s = (L * i) / n;
      const p = pathEl.getPointAtLength(s);
      const a = pathEl.getPointAtLength(Math.max(0, s - 0.75));
      const b = pathEl.getPointAtLength(Math.min(L, s + 0.75));
      let tx = b.x - a.x, ty = b.y - a.y;
      const m = Math.hypot(tx, ty) || 1;
      tx /= m; ty /= m;
      pts.push({ s, x: p.x, y: p.y, tx, ty, nx: -ty, ny: tx });
      ny += tx;
    }
    // "up" = the side of the path facing the top of the screen (one sign per path)
    const up = ny >= 0 ? -1 : 1;
    return { L, pts, up, d: n / L };
  }
  // Same geometry, built from an array of [x, y] screen points (no DOM needed).
  // Tangents are averaged over a few pixels so sharp route corners stay calm.
  function sampleFromPoints(points) {
    if (!points || points.length < 2) return null;
    const cum = [0];
    for (let i = 1; i < points.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    }
    const L = cum[cum.length - 1];
    if (L < 2) return null;
    const pointAt = (s) => {
      s = Math.max(0, Math.min(L, s));
      let lo = 0, hi = cum.length - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
      const seg = cum[hi] - cum[lo] || 1, w = (s - cum[lo]) / seg;
      return [points[lo][0] + (points[hi][0] - points[lo][0]) * w, points[lo][1] + (points[hi][1] - points[lo][1]) * w];
    };
    const n = Math.max(2, Math.ceil(L / STEP));
    const pts = [];
    let ny = 0;
    for (let i = 0; i <= n; i++) {
      const s = (L * i) / n;
      const p = pointAt(s), a = pointAt(s - 3), b = pointAt(s + 3);
      let tx = b[0] - a[0], ty = b[1] - a[1];
      const m = Math.hypot(tx, ty) || 1;
      tx /= m; ty /= m;
      pts.push({ s, x: p[0], y: p[1], tx, ty, nx: -ty, ny: tx });
      ny += tx;
    }
    return { L, pts, up: ny >= 0 ? -1 : 1, d: n / L };
  }

  function at(G, s) {
    const i = Math.max(0, Math.min(G.pts.length - 1, Math.round(s * G.d)));
    return G.pts[i];
  }
  // interpolated point at arc length s, offset v along the normal
  function local(G, s, v, side) {
    s = Math.max(0, Math.min(G.L, s));
    const x = s * G.d, i = Math.min(G.pts.length - 1, Math.floor(x));
    const a = G.pts[i], b = G.pts[Math.min(G.pts.length - 1, i + 1)], w = x - i;
    const px = a.x + (b.x - a.x) * w, py = a.y + (b.y - a.y) * w;
    const nx = a.nx + (b.nx - a.nx) * w, ny = a.ny + (b.ny - a.ny) * w;
    return [px + nx * v * side, py + ny * v * side];
  }
  // evenly spaced event positions (with optional seeded jitter), clear of the ends
  function events(G, every, jitter, seed) {
    const out = [];
    let i = 0;
    for (let s = every * 0.55; s < G.L - every * 0.35; s += every, i++) {
      out.push(s + (jitter ? (hash(i, seed) - 0.5) * jitter : 0));
    }
    return out;
  }
  const off = (p, o, side) => [p.x + p.nx * o * side, p.y + p.ny * o * side];
  const poly = (arr) => arr.map((q, i) => (i ? 'L' : 'M') + f(q[0]) + ' ' + f(q[1])).join('');

  // Each renderer returns a list of [tag, attrs] using "C" as the colour token.
  // Route-safe renderers: every pattern stays inside a narrow band around the
  // route (about ±4 px at scale 1) and always moves forward along it.
  // Each returns a list of [tag, attrs] using "C" as the colour token.
  const stroke = (d, w, extra) => ['path', Object.assign({ d, fill: 'none', stroke: 'C', 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, extra || {})];
  const R = {
    // Small rounded hops on one side: lightness, bounce. Motion: skipping forward.
    happiness(G, k, t, env) {
      const lam = 12 * k, A = 4 * k, ph = t == null ? 0 : t * 20 * k;
      const q = [];
      for (let s = 0; s <= G.L; s += 0.6) q.push(local(G, s, G.up * A * env(s) * Math.abs(Math.sin(Math.PI * (s - ph) / lam)), 1));
      return [stroke(poly(q), 2 * k)];
    },

    // Persistent droops: dense, rhythmic sags with only brief flat stretches
    // between — a steady ache that rarely lets up. Motion: slow spatial drift
    // with gentle breathing in amplitude.
    sadness(G, k, t, env) {
      const sag = 13 * k, flat = 3 * k, cyc = sag + flat, D = 3 * k;
      const breath = t == null ? 1 : 0.7 + 0.3 * (0.5 + 0.5 * Math.cos(t * 1.5));
      const ph = t == null ? 0 : t * 4.0 * k;
      const q = [];
      for (let s = 0; s <= G.L; s += 0.6) {
        const pos = ((s - ph) % cyc + cyc) % cyc;
        let v = 0;
        if (pos < sag) {
          const u = Math.pow(pos / sag, 1.4); // bottom sits late: a slow sink
          v = D * breath * Math.pow(Math.sin(Math.PI * u), 2);
        }
        q.push(local(G, s, -G.up * v * env(s), 1));
      }
      return [stroke(poly(q), 1.5 * k, { opacity: 0.85 })];
    },

    // A continuous line with a dense, even tremor. Motion: shivering, with a
    // regular shudder every 1.2 s in which the tremor swells and the line jerks.
    fear(G, k, t, env) {
      const A = 1.7 * k, lam = 3 * k;
      let amp = A, ph = 0, shift = 0;
      if (t != null) {
        const c = (t % 1.2) / 1.2;
        const burst = c < 0.4 ? Math.sin(Math.PI * c / 0.4) : 0;
        const flip = Math.floor(t * (burst > 0 ? 24 : 12)) % 2;
        amp = A * (1 + 0.9 * burst);
        ph = flip * Math.PI;
        shift = burst * 0.6 * k * (flip ? 1 : -1);
      }
      const q = [];
      for (let x = 0; x <= G.L; x += 0.35) {
        q.push(local(G, x, env(x) * (amp * Math.sin(2 * Math.PI * x / lam + ph) + shift), 1));
      }
      return [stroke(poly(q), 1.4 * k)];
    },

    // Tight, sharp zigzag of even teeth. Motion: shaking.
    anger(G, k, t, env) {
      const frame = t == null ? -1 : Math.floor(t * 22);
      const step = 6 * k, A = 4 * k;
      const q = [local(G, 0, 0, 1)];
      let i = 0;
      for (let s = step * 0.5; s < G.L - step * 0.3; s += step, i++) {
        const shake = frame < 0 ? 0 : (hash(i, frame + 100) * 2 - 1) * 0.35;
        q.push(local(G, s, (i % 2 ? 1 : -1) * A * (1 + shake) * env(s), 1));
      }
      q.push(local(G, G.L, 0, 1));
      return [stroke(poly(q), 2.2 * k, { 'stroke-linejoin': 'miter', 'stroke-miterlimit': 10, 'stroke-linecap': 'butt' })];
    },

    // Neutral: a plain straight line. Motion: a slow, gentle pulse in weight.
    neutral(G, k, t) {
      const q = [];
      for (let s = 0; s <= G.L; s += 2) q.push(local(G, s, 0, 1));
      q.push(local(G, G.L, 0, 1));
      const p = t == null ? 0.5 : 0.5 - 0.5 * Math.cos(2 * Math.PI * t / 1.8);
      return [stroke(poly(q), 1.6 * k * (0.8 + 0.5 * p), { opacity: 0.7 + 0.3 * p })];
    },

    // EKG heartbeat: flat baseline punctuated by sharp P-QRS-T spikes — a jolt of recognition.
    surprise(G, k, t, env) {
      const beatLen = 28 * k;
      const ph = t == null ? 0 : (t * 16 * k) % beatLen;
      const H = 6.5 * k;
      const q = [];
      for (let s = 0; s <= G.L; s += 0.4) {
        const pos = ((s - ph) % beatLen + beatLen) % beatLen;
        const u = pos / beatLen;
        let v = 0;
        if (u < 0.18)                  v = 1.0 * k * Math.sin(Math.PI * u / 0.18);          // P wave
        else if (u < 0.22)             v = -1.5 * k * Math.sin(Math.PI * (u - 0.18) / 0.04); // Q dip
        else if (u < 0.28)             { const r = (u - 0.22) / 0.06; v = H * (r < 0.5 ? r / 0.5 : 1 - (r - 0.5) / 0.5); } // R spike
        else if (u < 0.33)             v = -2.5 * k * Math.sin(Math.PI * (u - 0.28) / 0.05); // S dip
        else if (u < 0.50)             v = 2.0 * k * Math.sin(Math.PI * (u - 0.33) / 0.17);  // T wave
        q.push(local(G, s, G.up * v * env(s), 1));
      }
      return [stroke(poly(q), 1.8 * k)];
    },

    // Simple even squiggle: the original disgust line.
    disgust(G, k, t, env) {
      const lam = 8 * k, A = 3 * k;
      const ph = t == null ? 0 : t * 9 * k;
      const q = [];
      for (let s = 0; s <= G.L; s += 0.5) {
        q.push(local(G, s, A * Math.sin(2 * Math.PI * (s - ph) / lam) * env(s), 1));
      }
      return [stroke(poly(q), 1.6 * k)];
    },

    // Heavy nods: long flat stretches punctuated by rare, slow sags — nodding
    // off. The long rests between sags make the effort of staying awake visible.
    tired(G, k, t, env) {
      const cycLen = 50 * k;
      const ph = t == null ? 0 : t * 2.5 * k;
      const A = 5 * k;
      const q = [];
      for (let s = 0; s <= G.L; s += 0.7) {
        const pos = ((s - ph) % cycLen + cycLen) % cycLen;
        const u = pos / cycLen;
        let v = 0;
        if (u > 0.30 && u < 0.70) {
          // power < 1 broadens the sag bottom so it lingers at full droop
          v = Math.pow(Math.sin(Math.PI * (u - 0.30) / 0.40), 0.7) * A;
        }
        q.push(local(G, s, -G.up * v * env(s), 1));
      }
      return [stroke(poly(q), 2.2 * k, { opacity: 0.80 })];
    },

    // Pure square wave: flat plateaus at ±A with sharp vertical transitions.
    // Motion: the wave races forward.
    stressed(G, k, t, env) {
      const A = 3.5 * k, lam = 5 * k;
      const ph = t == null ? 0 : t * 22 * k;
      const q = [];
      for (let s = 0; s <= G.L; s += 0.35) {
        const sq = Math.sin(2 * Math.PI * (s - ph) / lam) >= 0 ? 1 : -1;
        q.push(local(G, s, A * sq * env(s), 1));
      }
      return [stroke(poly(q), 1.5 * k, { 'stroke-linejoin': 'miter', 'stroke-miterlimit': 10, 'stroke-linecap': 'butt' })];
    },

    // Prolate cycloid in the path's (arc-length, normal) frame:
    //   s(θ) = a·(cosθ − 1) + (2a/π)·θ
    //   v(θ) = a·sinθ
    // One 2π period advances 4a along the route and self-crosses at each
    // period boundary, drawing a narrow teardrop loop (θ 0→π, above the
    // path) followed by a wide sweeping arc (θ π→2π, below) — exactly the
    // chained cursive-e shape. Motion: gentle amplitude breathing.
    lost(G, k, t, env) {
      const a = 4.0 * k, b = 2 * a / Math.PI;
      const lw = 1.5 * k;
      const q = [];
      const theta_max = ((G.L / (4 * a)) + 1) * 2 * Math.PI;

      for (let theta = 0; theta <= theta_max; theta += 0.04) {
        const s = a * (Math.cos(theta) - 1) + b * theta;
        if (s < 0 || s > G.L) continue;
        const anim = t == null ? 1 : 1 + 0.18 * Math.sin(t * 1.4 + theta * 0.5);
        const sin_t = Math.sin(theta);
        const boost = sin_t > 0 ? 1 + 0.4 * sin_t : 1; // loop half peaks at 1.4× arc
        q.push(local(G, s, a * sin_t * boost * anim * env(s) * G.up, 1));
      }

      return q.length > 1 ? [stroke(poly(q), lw)] : [];
    },

  };

  function build(G, emotion, k, t) {
    const E = 8 * k;
    const env = (s) => smooth(0, E, s) * smooth(0, E, G.L - s);
    return R[emotion](G, k, t, env);
  }

  function colourFor(emotion, el) {
    try {
      const v = getComputedStyle(el || document.documentElement).getPropertyValue('--' + emotion).trim();
      if (v) return v;
    } catch (e) { /* no DOM */ }
    return EMOTIONS[emotion].hex;
  }

  function toMarkup(items, colour) {
    return items.map(([tag, a]) => {
      const attrs = Object.entries(a).map(([n, v]) => {
        if (v === 'C') v = colour;
        if (typeof v === 'number') v = f(v);
        return `${n}="${v}"`;
      }).join(' ');
      return `<${tag} ${attrs}/>`;
    }).join('');
  }

  // ---------- live symbols ----------
  const live = new Set();
  let playing = false, raf = 0, t0 = 0, clock = 0;

  function attach(pathEl, emotion, opts) {
    opts = opts || {};
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'emotion-line');
    pathEl.parentNode.insertBefore(g, pathEl.nextSibling);
    const prev = pathEl.style.visibility;
    pathEl.style.visibility = 'hidden';
    const sym = {
      path: pathEl, g, emotion, scale: opts.scale || 1, G: sample(pathEl),
      draw(t) {
        g.dataset.emotion = this.emotion;
        g.style.color = `var(--${this.emotion}, ${EMOTIONS[this.emotion].hex})`;
        g.innerHTML = toMarkup(build(this.G, this.emotion, this.scale, t), 'currentColor');
      },
      set(o) {
        if (o.emotion) this.emotion = o.emotion;
        if (o.scale) this.scale = o.scale;
        if (o.resample) this.G = sample(pathEl);
        this.draw(playing ? clock : null);
      },
      detach() { live.delete(sym); g.remove(); pathEl.style.visibility = prev; }
    };
    live.add(sym);
    sym.draw(playing ? clock : null);
    return sym;
  }

  function tick(now) {
    clock = (now - t0) / 1000;
    live.forEach((s) => s.draw(clock));
    raf = requestAnimationFrame(tick);
  }
  function play() {
    if (playing) return;
    playing = true;
    t0 = performance.now() - clock * 1000;
    raf = requestAnimationFrame(tick);
  }
  function pause() {
    playing = false;
    cancelAnimationFrame(raf);
    live.forEach((s) => s.draw(null));
  }

  function toSVG(pathEl, emotion, opts) {
    opts = opts || {};
    const items = build(sample(pathEl), emotion, opts.scale || 1, opts.time == null ? null : opts.time);
    return `<g id="${emotion}">${toMarkup(items, opts.colour || EMOTIONS[emotion].hex)}</g>`;
  }

  // Markup for a polyline of screen points, e.g. a projected map route.
  //   EmotionLines.renderPoints([[x, y], ...], 'fear', { scale, time, colour })
  // time: seconds for animation, or null/undefined for the static form.
  function renderPoints(points, emotion, opts) {
    opts = opts || {};
    const G = sampleFromPoints(points);
    if (!G) return '';
    const items = build(G, emotion, opts.scale || 1, opts.time == null ? null : opts.time);
    return toMarkup(items, opts.colour || EMOTIONS[emotion].hex);
  }

  global.EmotionLines = {
    EMOTIONS, attach, play, pause, toSVG, renderPoints,
    get playing() { return playing; },
    redrawAll() { live.forEach((s) => s.draw(playing ? clock : null)); }
  };
})(typeof window !== 'undefined' ? window : this);
