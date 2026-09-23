/*!
 * EmotionLines — path-following line symbols for the six basic emotions
 * (happiness, sadness, fear, disgust, anger, surprise) plus a neutral line.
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
 * Disgust and surprise have shape variants (single stroke, no added marks):
 *   disgust:  'recoil' (default) · 'retch' · 'loops'
 *   surprise: 'startle' (default) · 'gasp' · 'jolt'
 *   EmotionLines.setVariant('surprise', 'gasp');         // change the default
 *   EmotionLines.attach(p, 'disgust', { variant: 'retch' }); // per line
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
    disgust:   { label: 'Disgust',   hex: '#7C7F1E' },
    anger:     { label: 'Anger',     hex: '#D1352B' },
    surprise:  { label: 'Surprise',  hex: '#0E9AA7' },
    tired:     { label: 'Tired',     hex: '#9B8B6B' },
    neutral:   { label: 'Neutral',   hex: '#7D857F' }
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

    // Sighing droops: slow, smooth sags between long flat stretches. No cusps,
    // no added marks. Motion: slow breathing.
    sadness(G, k, t, env) {
      const droop = 22 * k, flat = 12 * k, cyc = droop + flat, D = 3 * k;
      const breath = t == null ? 1 : 0.7 + 0.3 * (0.5 + 0.5 * Math.cos(t * 1.5));
      const q = [];
      for (let s = 0; s <= G.L; s += 0.6) {
        const x = s - flat / 2 - cyc * Math.floor((s - flat / 2) / cyc);
        let v = 0;
        if (x < droop) {
          const u = Math.pow(x / droop, 1.4); // bottom sits late: a slow sink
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

    // Tight, heavy, sharp zigzag of uneven teeth. Motion: shaking.
    anger(G, k, t, env) {
      const frame = t == null ? -1 : Math.floor(t * 22);
      const q = [local(G, 0, 0, 1)];
      let s = 0, i = 0;
      while (true) {
        s += (4.5 + 3 * hash(i, 41)) * k;
        if (s >= G.L - 1.5 * k) break;
        const shake = frame < 0 ? 0 : (hash(i, frame + 100) * 2 - 1) * 0.35;
        const A = (2.6 + 1.8 * hash(i, 43)) * k * (1 + shake) * env(s);
        q.push(local(G, s, (i % 2 ? 1 : -1) * A, 1));
        i++;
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

    // Slow, heavy bilateral sway with noise-modulated amplitude — the line barely
    // keeps its rhythm, drooping through long, unhurried oscillations.
    tired(G, k, t, env) {
      const lam = 26 * k, A = 3.2 * k;
      const ph = t == null ? 0 : t * 5 * k;
      const q = [];
      for (let s = 0; s <= G.L; s += 0.7) {
        const sag = 0.3 + 0.7 * (noise(s / (lam * 2.3), 17) * 0.5 + 0.5);
        const v = G.up * A * sag * Math.sin(2 * Math.PI * (s - ph) / lam) * env(s);
        q.push(local(G, s, v, 1));
      }
      return [stroke(poly(q), 2.3 * k, { opacity: 0.78 })];
    },

    // ===== Disgust variants =====

    // Recoil waves: small crests that lean back toward the start, never folding over.
    'disgust:recoil'(G, k, t, env) {
      const lam = 11 * k, tt = t == null ? 0 : t;
      const pts = [];
      for (let tau = 0; tau <= G.L; tau += 0.4) {
        const e = env(tau);
        const h = k * (3 + 0.9 * noise(tau / lam * 1.3, 61)) * e;
        const c = 0.9 * lam / (2 * Math.PI) * e;
        const th = 2 * Math.PI * (tau + tt * 5 * k) / lam;
        pts.push(local(G, tau - c * Math.sin(th), h * Math.sin(th), 1));
      }
      return [stroke(poly(pts), 1.7 * k)];
    },

    // Retch: calm stretches seized by short, cramped spasms.
    'disgust:retch'(G, k, t, env) {
      const ev = events(G, 36 * k, 10 * k, 71), W = 22 * k, lc = 3.6 * k, A = 3.4 * k;
      const pts = [];
      for (let tau = 0; tau <= G.L; tau += 0.4) {
        let v = 0;
        ev.forEach((e, i) => {
          const x = tau - e;
          if (x < -W / 2 || x > W / 2) return;
          const bell = Math.pow(Math.cos(Math.PI * x / W), 2);
          let amp = 1;
          if (t != null) {
            const c = (t / 1.7 + hash(i, 72)) % 1;
            amp = 0.3 + 0.9 * Math.exp(-c * 5) + 0.1 * Math.sin(t * 23 + i);
          }
          v += A * amp * bell * Math.sin(2 * Math.PI * x / lc) * (0.85 + 0.3 * hash(i, 73));
        });
        pts.push(local(G, tau, v * env(tau), 1));
      }
      return [stroke(poly(pts), 1.5 * k)];
    },

    // Recoil loops: tiny knots centred on the route.
    'disgust:loops'(G, k, t, env) {
      const lam = 8 * k, r = lam / (2 * Math.PI), tt = t == null ? 0 : t;
      const pts = [];
      for (let tau = 0; tau <= G.L; tau += 0.3) {
        const e = env(tau);
        const d = r * (1.7 + 0.5 * noise(tau / lam * 0.9, 81)) * e;
        const th = 2 * Math.PI * (tau + tt * 4 * k) / lam;
        pts.push(local(G, tau - d * Math.sin(th), 1.1 * d * Math.cos(th), 1));
      }
      return [stroke(poly(pts), 1.4 * k)];
    },

    // ===== Surprise variants =====

    // Startle: a flat line with a short needle spike that rings out.
    'surprise:startle'(G, k, t, env) {
      const ev = events(G, 40 * k, 0, 0), H = 6.5 * k, rise = 1.2 * k, per = 4.5 * k, dec = 4 * k;
      const taus = [];
      for (let tau = 0; tau <= G.L; tau += 0.4) taus.push(tau);
      ev.forEach((e) => taus.push(e, e - rise));
      taus.sort((a, b) => a - b);
      const pts = taus.map((tau) => {
        let v = 0;
        ev.forEach((e, i) => {
          const x = tau - e;
          if (x < -rise || x > 5 * dec) return;
          let amp = 1;
          if (t != null) {
            const c = (t / 2.8 + i * 0.37) % 1;
            amp = c < 0.04 ? c / 0.04 : 0.1 + 0.9 * Math.exp(-(c - 0.04) * 4);
          }
          v += x < 0 ? H * amp * (1 + x / rise)
            : H * amp * Math.exp(-x / dec) * Math.cos(2 * Math.PI * x / per) * (x < per / 4 ? 1 : 0.55);
        });
        return local(G, tau, G.up * v * env(tau), 1);
      });
      return [stroke(poly(pts), 1.5 * k, { 'stroke-linejoin': 'miter', 'stroke-miterlimit': 14 })];
    },

    // Gasp: a calm line that opens into a small O threaded on the route.
    'surprise:gasp'(G, k, t, env) {
      const ev = events(G, 40 * k, 0, 0), R0 = 3.6 * k;
      let d = '', from = 0;
      const arcs = [];
      ev.forEach((e, i) => {
        let sc = 1;
        if (t != null) {
          const c = (t / 2.6 + i * 0.37) % 1;
          if (c < 0.08) sc = 0.25 + 1.05 * smooth(0, 0.08, c);
          else if (c < 0.2) sc = 1.3 - 0.3 * smooth(0.08, 0.2, c);
          else if (c > 0.7) sc = 1 - 0.75 * smooth(0.7, 1, c);
        }
        const R = R0 * sc * env(e);
        const line = [];
        for (let s = from; s < e - R; s += 0.6) line.push(local(G, s, 0, 1));
        const top = [], bot = [];
        for (let a = 0; a <= Math.PI + 1e-6; a += Math.PI / 24) {
          top.push(local(G, e - R * Math.cos(a), R * 1.15 * Math.sin(a), 1));
          bot.push(local(G, e - R * Math.cos(a), -R * 1.15 * Math.sin(a), 1));
        }
        d += poly(line.concat(top));
        arcs.push(poly(bot));
        from = e + R;
      });
      const tail = [];
      for (let s = from; s <= G.L; s += 0.6) tail.push(local(G, s, 0, 1));
      tail.push(local(G, G.L, 0, 1));
      d += poly(tail) + arcs.join('');
      return [stroke(d, 1.5 * k)];
    },

    // Jolt: the line snaps a step to one side, then eases back onto the route.
    'surprise:jolt'(G, k, t, env) {
      const ev = events(G, 40 * k, 0, 0), J = 4.5 * k, snap = 0.5 * k, back = 18 * k;
      const taus = [];
      for (let tau = 0; tau <= G.L; tau += 0.4) taus.push(tau);
      ev.forEach((e) => taus.push(e, e + snap));
      taus.sort((a, b) => a - b);
      const pts = taus.map((tau) => {
        let v = 0;
        ev.forEach((e, i) => {
          const x = tau - e;
          if (x < 0 || x > back) return;
          let amp = 1;
          if (t != null) {
            const c = (t / 2.4 + i * 0.37) % 1;
            amp = c < 0.03 ? c / 0.03 : 1 - 0.85 * smooth(0.03, 1, c);
          }
          const u = Math.max(0, (x - snap) / (back - snap));
          v += J * amp * (x < snap ? x / snap : Math.pow(1 - u, 2.2));
        });
        return local(G, tau, G.up * v * env(tau), 1);
      });
      return [stroke(poly(pts), 1.5 * k, { 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter', 'stroke-miterlimit': 14 })];
    }
  };

  // Default shape for each emotion that has variants.
  const VARIANTS = {
    disgust: { current: 'recoil', options: ['recoil', 'retch', 'loops'] },
    surprise: { current: 'startle', options: ['startle', 'gasp', 'jolt'] }
  };
  function resolve(emotion, variant) {
    if (R[emotion]) return R[emotion];
    const v = variant || (VARIANTS[emotion] && VARIANTS[emotion].current);
    return R[emotion + ':' + v];
  }

  function build(G, emotion, k, t, variant) {
    const E = 8 * k;
    const env = (s) => smooth(0, E, s) * smooth(0, E, G.L - s);
    return resolve(emotion, variant)(G, k, t, env);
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
      path: pathEl, g, emotion, variant: opts.variant || null, scale: opts.scale || 1, G: sample(pathEl),
      draw(t) {
        g.dataset.emotion = this.emotion;
        g.style.color = `var(--${this.emotion}, ${EMOTIONS[this.emotion].hex})`;
        g.innerHTML = toMarkup(build(this.G, this.emotion, this.scale, t, this.variant), 'currentColor');
      },
      set(o) {
        if (o.emotion) this.emotion = o.emotion;
        if ('variant' in o) this.variant = o.variant;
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
    const items = build(sample(pathEl), emotion, opts.scale || 1, opts.time == null ? null : opts.time, opts.variant);
    return `<g id="${emotion}${opts.variant ? '-' + opts.variant : ''}">${toMarkup(items, opts.colour || EMOTIONS[emotion].hex)}</g>`;
  }

  // Markup for a polyline of screen points, e.g. a projected map route.
  //   EmotionLines.renderPoints([[x, y], ...], 'fear', { scale, time, variant, colour })
  // time: seconds for animation, or null/undefined for the static form.
  function renderPoints(points, emotion, opts) {
    opts = opts || {};
    const G = sampleFromPoints(points);
    if (!G) return '';
    const items = build(G, emotion, opts.scale || 1, opts.time == null ? null : opts.time, opts.variant);
    return toMarkup(items, opts.colour || EMOTIONS[emotion].hex);
  }

  global.EmotionLines = {
    EMOTIONS, VARIANTS, attach, play, pause, toSVG, renderPoints,
    // choose the default shape for disgust or surprise, e.g. setVariant('surprise', 'gasp')
    setVariant(emotion, variant) {
      VARIANTS[emotion].current = variant;
      live.forEach((s) => { if (s.emotion === emotion && !s.variant) s.draw(playing ? clock : null); });
    },
    get playing() { return playing; },
    redrawAll() { live.forEach((s) => s.draw(playing ? clock : null)); }
  };
})(typeof window !== 'undefined' ? window : this);
