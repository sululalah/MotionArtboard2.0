/*  BodyFusion — pose + body-segmentation + optical-flow fusion
 *
 *  Why three sources:
 *   • Pose (MoveNet)   knows WHICH joint is WHERE, but drops / hallucinates joints on fast or
 *                      unusual dance moves and runs at a low rate.
 *   • Segmentation     knows WHERE THE BODY IS (silhouette + 24 part labels). A joint the pose model
 *                      "estimates" outside the silhouette is a hallucination → rejected.
 *                      It can also re-acquire hands / feet / head that pose lost.
 *   • Optical flow     (pyramidal Lucas-Kanade) moves every joint smoothly on EVERY frame and carries
 *                      it through motion blur and short dropouts, so the pose model only has to
 *                      correct drift instead of producing every position.
 *
 *  All coordinates are in "analysis frame" pixels (the same canvas the pose model sees).
 *  Pure JS, no DOM access: works in the browser and in Node (for tests).
 */
(function (root) {
  'use strict';

  const KP_NAMES = ['nose', 'left_eye', 'right_eye', 'left_ear', 'right_ear', 'left_shoulder', 'right_shoulder',
    'left_elbow', 'right_elbow', 'left_wrist', 'right_wrist', 'left_hip', 'right_hip', 'left_knee', 'right_knee',
    'left_ankle', 'right_ankle'];
  const PARENT = {
    left_elbow: 'left_shoulder', left_wrist: 'left_elbow', right_elbow: 'right_shoulder', right_wrist: 'right_elbow',
    left_knee: 'left_hip', left_ankle: 'left_knee', right_knee: 'right_hip', right_ankle: 'right_knee'
  };
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // ───────────────────────── BodyPix label tables ─────────────────────────
  // 0,1 face · 2-5 upper arms · 6-9 lower arms · 10,11 hands · 12,13 torso
  // 14-17 upper legs · 18-21 lower legs · 22,23 feet · 24/255 background
  const mkSet = (arr) => { const s = new Uint8Array(256); arr.forEach(i => { s[i] = 1; }); return s; };
  const FACE = [0, 1], ARMS_UP = [2, 3, 4, 5], ARMS_LO = [6, 7, 8, 9], HANDS = [10, 11], TORSO = [12, 13];
  const LEG_UP = [14, 15, 16, 17], LEG_LO = [18, 19, 20, 21], FEET = [22, 23];
  const KP_LABELS = {};
  KP_NAMES.forEach(n => {
    let a;
    if (/nose|eye|ear/.test(n)) a = FACE;
    else if (/shoulder/.test(n)) a = [...ARMS_UP, ...TORSO];
    else if (/elbow/.test(n)) a = [...ARMS_UP, ...ARMS_LO];
    else if (/wrist/.test(n)) a = [...ARMS_LO, ...HANDS];
    else if (/hip/.test(n)) a = [...TORSO, ...LEG_UP];
    else if (/knee/.test(n)) a = [...LEG_UP, ...LEG_LO];
    else a = [...LEG_LO, ...FEET];
    KP_LABELS[n] = mkSet(a);
  });
  // extremities that segmentation may re-acquire (label sets are side-agnostic on purpose)
  const SEG_ENDPOINT = {
    nose: mkSet(FACE), left_wrist: mkSet(HANDS), right_wrist: mkSet(HANDS),
    left_ankle: mkSet(FEET), right_ankle: mkSet(FEET)
  };

  const GROUP = { head: 0, torso: 1, hips: 2, leftHand: 3, rightHand: 4, leftFoot: 5, rightFoot: 6 };
  const LABEL_TO_GROUP = new Uint8Array(256).fill(255);
  FACE.forEach(i => { LABEL_TO_GROUP[i] = GROUP.head; });
  [2, 3, 6, 7, 10].forEach(i => { LABEL_TO_GROUP[i] = GROUP.leftHand; });
  [4, 5, 8, 9, 11].forEach(i => { LABEL_TO_GROUP[i] = GROUP.rightHand; });
  TORSO.forEach(i => { LABEL_TO_GROUP[i] = GROUP.torso; });
  [14, 15, 18, 19, 22].forEach(i => { LABEL_TO_GROUP[i] = GROUP.leftFoot; });
  [16, 17, 20, 21, 23].forEach(i => { LABEL_TO_GROUP[i] = GROUP.rightFoot; });

  // ───────────────────────── Pyramidal Lucas-Kanade ─────────────────────────
  function downsample(src, w, h) {
    const nw = w >> 1, nh = h >> 1, out = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        const i = (2 * y) * w + 2 * x;
        out[y * nw + x] = (src[i] + src[i + 1] + src[i + w] + src[i + w + 1]) * 0.25;
      }
    }
    return { d: out, w: nw, h: nh };
  }
  function buildPyramid(gray, w, h, levels) {
    const P = [{ d: Float32Array.from(gray), w, h }];
    for (let l = 1; l < levels; l++) {
      const p = P[l - 1];
      if (p.w < 24 || p.h < 24) break;
      P.push(downsample(p.d, p.w, p.h));
    }
    return P;
  }
  function sample(img, x, y) {
    const w = img.w, h = img.h, d = img.d;
    if (x < 0) x = 0; else if (x > w - 1.001) x = w - 1.001;
    if (y < 0) y = 0; else if (y > h - 1.001) y = h - 1.001;
    const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
    return d[i] * (1 - fx) * (1 - fy) + d[i + 1] * fx * (1 - fy) + d[i + w] * (1 - fx) * fy + d[i + w + 1] * fx * fy;
  }

  const _T = new Float32Array(32 * 32), _IX = new Float32Array(32 * 32), _IY = new Float32Array(32 * 32);
  /** Track one point from pyramid P0 to P1. Returns displacement at level-0 resolution. */
  function lkTrack(P0, P1, x, y, opt) {
    const R = opt.win, L = Math.min(P0.length, P1.length) - 1, eps2 = 0.03 * 0.03;
    const n = (2 * R + 1) * (2 * R + 1);
    let gx = (opt.gx || 0) / (1 << L), gy = (opt.gy || 0) / (1 << L);
    let lowTexture = false, minEig = 0;
    for (let l = L; l >= 0; l--) {
      const A = P0[l], B = P1[l], s = 1 / (1 << l), px = x * s, py = y * s;
      let gxx = 0, gxy = 0, gyy = 0, k = 0;
      for (let j = -R; j <= R; j++) {
        for (let i = -R; i <= R; i++, k++) {
          const sx = px + i, sy = py + j;
          _T[k] = sample(A, sx, sy);
          const ix = (sample(A, sx + 1, sy) - sample(A, sx - 1, sy)) * 0.5;
          const iy = (sample(A, sx, sy + 1) - sample(A, sx, sy - 1)) * 0.5;
          _IX[k] = ix; _IY[k] = iy;
          gxx += ix * ix; gxy += ix * iy; gyy += iy * iy;
        }
      }
      const det = gxx * gyy - gxy * gxy;
      if (l === 0) {
        minEig = (gxx + gyy - Math.sqrt((gxx - gyy) * (gxx - gyy) + 4 * gxy * gxy)) / 2 / n;
        lowTexture = minEig < opt.minEig;
      }
      if (det > 1e-6) {
        for (let it = 0; it < opt.iters; it++) {
          let bx = 0, by = 0;
          k = 0;
          for (let j = -R; j <= R; j++) {
            for (let i = -R; i <= R; i++, k++) {
              const dI = _T[k] - sample(B, px + i + gx, py + j + gy);
              bx += dI * _IX[k]; by += dI * _IY[k];
            }
          }
          const dx = (gyy * bx - gxy * by) / det, dy = (gxx * by - gxy * bx) / det;
          gx += dx; gy += dy;
          if (dx * dx + dy * dy < eps2) break;
        }
      }
      if (l > 0) { gx *= 2; gy *= 2; }
    }
    // residual at level 0
    const A0 = P0[0], B0 = P1[0];
    let err = 0, k = 0;
    for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++, k++) err += Math.abs(sample(A0, x + i, y + j) - sample(B0, x + i + gx, y + j + gy));
    err /= n;
    const inside = x >= 2 && y >= 2 && x < A0.w - 2 && y < A0.h - 2 && x + gx >= 2 && y + gy >= 2 && x + gx < A0.w - 2 && y + gy < A0.h - 2;
    return { dx: gx, dy: gy, err, minEig, ok: !lowTexture && inside };
  }
  /** Forward-backward checked tracking of many points. */
  function trackPoints(P0, P1, pts, opt) {
    return pts.map(p => {
      const f = lkTrack(P0, P1, p.x, p.y, { win: opt.win, iters: opt.iters, minEig: opt.minEig, gx: p.gx, gy: p.gy });
      if (!f.ok || f.err > opt.maxErr) return { ok: false, dx: 0, dy: 0, err: f.err };
      const b = lkTrack(P1, P0, p.x + f.dx, p.y + f.dy, { win: opt.win, iters: opt.iters, minEig: 0, gx: -f.dx, gy: -f.dy });
      const fb = Math.hypot(f.dx + b.dx, f.dy + b.dy);
      return { ok: fb < opt.fb, dx: f.dx, dy: f.dy, err: f.err, fb };
    });
  }

  // ───────────────────────── One Euro filter ─────────────────────────
  class OneEuro {
    constructor(minCutoff, beta, dCutoff) { this.minC = minCutoff; this.beta = beta; this.dC = dCutoff || 1.0; this.reset(); }
    reset() { this.t = null; this.xp = 0; this.dxp = 0; }
    static alpha(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
    filter(x, t) {
      if (this.t === null) { this.t = t; this.xp = x; this.dxp = 0; return x; }
      const dt = Math.max(1e-3, (t - this.t) / 1000);
      const dx = (x - this.xp) / dt;
      this.dxp += OneEuro.alpha(this.dC, dt) * (dx - this.dxp);
      const cutoff = this.minC + this.beta * Math.abs(this.dxp);
      this.xp += OneEuro.alpha(cutoff, dt) * (x - this.xp);
      this.t = t;
      return this.xp;
    }
  }

  // ───────────────────────── Fusion tracker ─────────────────────────
  const DEFAULTS = {
    useFlow: true, useSeg: true,
    flowWidth: 192, levels: 3, win: 6, iters: 8, minEig: 3, maxErr: 35, fb: 1.6,
    minPoseConf: 0.12, onConf: 0.28, offConf: 0.14,
    poseTrust: 0.92,                  // how strongly a confident pose measurement pulls the state
    hallucinationConf: 0.55, partMismatchConf: 0.4,          // pose joint outside silhouette is rejected below this confidence
    flowDecay: 0.985, deadDecay: 0.9, // per-frame confidence decay without a pose measurement
    maxAgeFlow: 24, maxDead: 8,       // frames a joint may live on flow only / on dead-reckoning only
    jumpPx: 90,                       // innovation above this + low confidence = suspicious
    gateBasePx: 16, maskMaxAgeMs: 700,
    reacquireMs: 1500, segMinPx: 10, segAssistAge: 6, supportedAgeMul: 4,
    euroMinCutoff: 1.6, euroBeta: 0.04,
    historyLen: 90
  };

  class BodyFusion {
    constructor(opts) {
      this.cfg = Object.assign({}, DEFAULTS, opts || {});
      this.W = 0; this.H = 0; this.FW = 0; this.FH = 0; this.fs = 1;
      this.kp = {};
      KP_NAMES.forEach(n => {
        this.kp[n] = {
          x: 0, y: 0, vx: 0, vy: 0, conf: 0, visible: false, age: 999, dead: 0, flowOk: false, supported: false, src: 'none',
          lastSeenT: -1e9, boneLen: 0, boneN: 0, rejected: 0,
          fx: new OneEuro(this.cfg.euroMinCutoff, this.cfg.euroBeta), fy: new OneEuro(this.cfg.euroMinCutoff, this.cfg.euroBeta)
        };
      });
      this.frameId = 0; this.lastT = 0; this.prevPyr = null; this.mask = null; this.hist = [];
      this.stats = { flowOk: 0, flowTried: 0, poseRejected: 0, poseAccepted: 0, segAssists: 0 };
    }
    configure(o) { Object.assign(this.cfg, o); }
    setSize(W, H) {
      if (W === this.W && H === this.H) return;
      this.W = W; this.H = H;
      this.FW = this.cfg.flowWidth; this.FH = Math.max(24, Math.round(H * this.FW / W)); this.fs = this.FW / W;
      this.prevPyr = null; this.mask = null; this.hist = [];
    }
    flowSize() { return { w: this.FW, h: this.FH }; }
    reset() {
      KP_NAMES.forEach(n => {
        const s = this.kp[n];
        Object.assign(s, { x: 0, y: 0, vx: 0, vy: 0, conf: 0, visible: false, age: 999, dead: 0, flowOk: false, src: 'none', lastSeenT: -1e9, boneLen: 0, boneN: 0 });
        s.fx.reset(); s.fy.reset();
      });
      this.prevPyr = null; this.mask = null; this.hist = []; this.frameId = 0;
    }

    // ── history (for latency-compensated corrections) ──
    _pushHist(t) {
      const pos = {};
      KP_NAMES.forEach(n => { const s = this.kp[n]; pos[n] = [s.x, s.y, s.visible ? 1 : 0]; });
      this.hist.push({ id: this.frameId, t, pos });
      if (this.hist.length > this.cfg.historyLen) this.hist.shift();
    }
    _histAt(id) {
      for (let i = this.hist.length - 1; i >= 0; i--) if (this.hist[i].id === id) return this.hist[i];
      return null;
    }
    /** How far (analysis px) the named joints moved since frame `id` — used to carry stale masks forward. */
    displacementSince(id, names) {
      const h = this._histAt(id);
      if (!h) return { dx: 0, dy: 0, n: 0 };
      let dx = 0, dy = 0, n = 0;
      names.forEach(nm => {
        const s = this.kp[nm], r = h.pos[nm];
        if (s.visible && r && r[2]) { dx += s.x - r[0]; dy += s.y - r[1]; n++; }
      });
      return n ? { dx: dx / n, dy: dy / n, n } : { dx: 0, dy: 0, n: 0 };
    }

    // ── mask helpers ──
    _maskFresh(t) { return !!this.mask && this.cfg.useSeg && (t - this.mask.t) < this.cfg.maskMaxAgeMs; }
    _maskSupport(x, y, r, labelSet) {
      const m = this.mask, sx = m.w / this.W, sy = m.h / this.H;
      const cx = x * sx, cy = y * sy, rm = Math.max(2, r * sx);
      let fg = 0, grp = 0, n = 0;
      const x0 = Math.max(0, Math.floor(cx - rm)), x1 = Math.min(m.w - 1, Math.ceil(cx + rm));
      const y0 = Math.max(0, Math.floor(cy - rm)), y1 = Math.min(m.h - 1, Math.ceil(cy + rm));
      const step = rm > 12 ? 2 : 1, r2 = rm * rm;
      for (let yy = y0; yy <= y1; yy += step) {
        for (let xx = x0; xx <= x1; xx += step) {
          const dx = xx - cx, dy = yy - cy;
          if (dx * dx + dy * dy > r2) continue;
          n++;
          const lab = m.labels[yy * m.w + xx];
          if (lab !== 255) { fg++; if (labelSet && labelSet[lab]) grp++; }
        }
      }
      return { fg, grp, n, groupFrac: fg ? grp / fg : 0 };
    }
    _gateRadius(s, t) {
      const ageS = Math.max(0, (t - this.mask.t) / 1000);
      return this.cfg.gateBasePx + Math.hypot(s.vx, s.vy) * ageS;
    }

    // ── per-frame optical-flow propagation ──
    /** @param gray Uint8Array (flowSize().w × .h) luma of the current frame; may be null when flow is off */
    stepFlow(gray, t, shared) {
      const cfg = this.cfg;
      if (shared) this.frameId = shared.frameId; else this.frameId++;   // `shared` = {pyr, frameId}: one pyramid for every tracked person
      const dt = this.lastT ? clamp((t - this.lastT) / 1000, 0.005, 0.2) : 1 / 30;
      this.lastT = t;
      const pyr = shared ? shared.pyr : ((cfg.useFlow && gray) ? buildPyramid(gray, this.FW, this.FH, cfg.levels) : null);
      const prev = this.prevPyr;
      const vis = KP_NAMES.filter(n => this.kp[n].visible);
      let res = null;
      if (pyr && prev && vis.length) {
        const fs = this.fs;
        const pts = vis.map(n => { const s = this.kp[n]; return { x: s.x * fs, y: s.y * fs, gx: s.vx * dt * fs, gy: s.vy * dt * fs }; });
        res = trackPoints(prev, pyr, pts, cfg);
      }
      const maskOk = this._maskFresh(t);
      vis.forEach((n, i) => {
        const s = this.kp[n];
        let nx, ny;
        const r = res && res[i];
        this.stats.flowTried++;
        if (r && r.ok && Math.hypot(r.dx, r.dy) / this.fs < 0.45 * this.W) {
          nx = s.x + r.dx / this.fs; ny = s.y + r.dy / this.fs; s.flowOk = true; s.dead = 0; this.stats.flowOk++;
        } else {
          nx = s.x + s.vx * dt * 0.6; ny = s.y + s.vy * dt * 0.6; s.flowOk = false; s.dead++;
        }
        nx = clamp(nx, -0.1 * this.W, 1.1 * this.W); ny = clamp(ny, -0.1 * this.H, 1.1 * this.H);
        s.vx = 0.5 * s.vx + 0.5 * (nx - s.x) / dt; s.vy = 0.5 * s.vy + 0.5 * (ny - s.y) / dt;
        s.x = nx; s.y = ny; s.age++;
        s.conf *= s.flowOk ? (s.supported ? 0.997 : cfg.flowDecay) : cfg.deadDecay;
        s.supported = false;
        if (maskOk) {
          const sup = this._maskSupport(s.x, s.y, this._gateRadius(s, t), KP_LABELS[n]);
          if (sup.fg === 0) { s.conf *= 0.7; s.src = 'flow'; }   // joint drifted off the silhouette
          else if (sup.groupFrac >= 0.25) s.supported = true;     // flow AND silhouette agree → trust it for longer
        }
        if (s.src === 'pose' || s.src === 'seg') s.src = s.flowOk ? 'flow' : 'dead';
        const ageLimit = s.supported && s.flowOk ? cfg.maxAgeFlow * cfg.supportedAgeMul : cfg.maxAgeFlow;
        if (s.conf < cfg.offConf || s.age > ageLimit || s.dead > cfg.maxDead) { s.visible = false; s.src = 'none'; s.fx.reset(); s.fy.reset(); }
      });
      this.prevPyr = pyr;
      this._pushHist(t);
      return this.frameId;
    }

    // ── pose measurement (arrives late: compare against the state AT the frame it was computed on) ──
    ingestPose(pose, frameId, t) {
      if (!pose) return;
      const cfg = this.cfg, h = this._histAt(frameId), maskOk = this._maskFresh(t);
      KP_NAMES.forEach(n => {
        const m = pose[n] || (pose.keypoints && pose.keypoints.find(k => k.name === n));
        if (!m) return;
        let c = m.confidence !== undefined ? m.confidence : (m.score || 0);
        if (c < cfg.minPoseConf) return;
        const s = this.kp[n];
        // 1) silhouette gate — a joint "estimated" where there is no body is a hallucination
        if (maskOk) {
          const sup = this._maskSupport(m.x, m.y, this._gateRadius(s, t), KP_LABELS[n]);
          if (sup.fg === 0) {
            if (c < cfg.hallucinationConf) { s.rejected++; this.stats.poseRejected++; return; }
            c *= 0.6;
          } else if (sup.groupFrac >= 0.25) c = Math.min(1, c * 1.12);
          else if (sup.groupFrac < 0.05) {                          // body is there, but not the right PART (e.g. ankle reported on the torso)
            if (c < cfg.partMismatchConf) { s.rejected++; this.stats.poseRejected++; return; }
            c *= 0.75;
          }
        }
        // 2) bone-length gate
        const pn = PARENT[n];
        if (pn && this.kp[pn].visible && s.boneN >= 8) {
          const len = Math.hypot(m.x - this.kp[pn].x, m.y - this.kp[pn].y);
          if ((len > s.boneLen * 1.8 || len < s.boneLen * 0.3) && c < 0.7) { s.rejected++; this.stats.poseRejected++; return; }
        }
        // 3) fuse
        if (!s.visible) {
          s.x = m.x; s.y = m.y; s.vx = 0; s.vy = 0; s.conf = c; s.visible = true; s.fx.reset(); s.fy.reset();
        } else {
          const ref = h && h.pos[n] && h.pos[n][2] ? h.pos[n] : null;
          const ix = m.x - (ref ? ref[0] : s.x), iy = m.y - (ref ? ref[1] : s.y);
          let K = Math.pow(c, 0.8) * cfg.poseTrust;
          if (s.flowOk && c < 0.4) K *= 0.5;                       // flow is healthy, pose is unsure → keep flow
          if (Math.hypot(ix, iy) > cfg.jumpPx && c < 0.5) K *= 0.4; // big jump on low confidence
          s.x += K * ix; s.y += K * iy;
          s.conf = 0.6 * c + 0.4 * s.conf;
        }
        s.age = 0; s.dead = 0; s.src = 'pose'; s.lastSeenT = t;
        this.stats.poseAccepted++;
        if (pn && this.kp[pn].visible && c > 0.6) {
          const len = Math.hypot(s.x - this.kp[pn].x, s.y - this.kp[pn].y);
          if (len > 4) { s.boneLen = s.boneN ? s.boneLen * 0.9 + len * 0.1 : len; s.boneN++; }
        }
      });
    }

    // ── segmentation mask: {labels:Uint8Array(w*h, 255=background), w, h} ──
    ingestMask(mask, frameId, t) {
      this.mask = { labels: mask.labels, w: mask.w, h: mask.h, frameId, t };
      if (!this.cfg.useSeg || this.cfg.segReacquire === false) return;
      Object.keys(SEG_ENDPOINT).forEach(n => {
        const s = this.kp[n];
        if (s.visible && s.age <= this.cfg.segAssistAge) return;  // pose is recent enough, nothing to fix
        if (!s.visible && t - s.lastSeenT > this.cfg.reacquireMs) return;
        // the mask describes the body at `frameId`; the joint has moved since → search where it WAS, then carry the result forward
        const d = s.visible ? this.displacementSince(frameId, [n]) : { dx: 0, dy: 0 };
        const c = this._segCentroid(SEG_ENDPOINT[n], s.x - d.dx, s.y - d.dy, s.visible ? 48 + Math.hypot(s.vx, s.vy) * 0.25 : 0.3 * this.W);
        if (!c) return;
        c.x += d.dx; c.y += d.dy;
        if (s.visible) { s.x += 0.35 * (c.x - s.x); s.y += 0.35 * (c.y - s.y); s.conf = Math.max(s.conf, 0.32); s.age = Math.min(s.age, this.cfg.segAssistAge); }
        else { s.x = c.x; s.y = c.y; s.vx = 0; s.vy = 0; s.conf = 0.32; s.visible = true; s.age = 0; s.dead = 0; s.fx.reset(); s.fy.reset(); }
        s.src = 'seg'; this.stats.segAssists++;
      });
    }
    _segCentroid(labelSet, cx, cy, radius) {
      const m = this.mask, sx = this.W / m.w, sy = this.H / m.h;
      let sumx = 0, sumy = 0, cnt = 0;
      const r2 = radius * radius;
      for (let y = 0; y < m.h; y++) {
        const ay = (y + 0.5) * sy;
        if (Math.abs(ay - cy) > radius) continue;
        for (let x = 0; x < m.w; x++) {
          const lab = m.labels[y * m.w + x];
          if (!labelSet[lab]) continue;
          const ax = (x + 0.5) * sx, dx = ax - cx, dy = ay - cy;
          if (dx * dx + dy * dy > r2) continue;
          sumx += ax; sumy += ay; cnt++;
        }
      }
      return cnt >= this.cfg.segMinPx ? { x: sumx / cnt, y: sumy / cnt, n: cnt } : null;
    }

    // ── output ──
    getPose(t) {
      const now = t !== undefined ? t : this.lastT;
      const out = { keypoints: [], visibleCount: 0 };
      KP_NAMES.forEach(n => {
        const s = this.kp[n];
        let x = s.x, y = s.y;
        if (s.visible) { x = s.fx.filter(s.x, now); y = s.fy.filter(s.y, now); out.visibleCount++; }
        const k = { name: n, x, y, confidence: s.visible ? clamp(s.conf, 0, 1) : 0, visible: s.visible, src: s.src };
        out[n] = k; out.keypoints.push(k);
      });
      return out;
    }

    /** Assign every foreground mask pixel to a colour group (0..6, 255 = background).
     *  Pose gives identity (nearest bone), BodyPix labels are the fallback where pose has nothing. */
    _boneSet() {
      const P = n => (this.kp[n].visible ? this.kp[n] : null);
      const ls = P('left_shoulder'), rs = P('right_shoulder'), lh = P('left_hip'), rh = P('right_hip');
      const mid = (a, b) => (a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : (a || b));
      const ms = mid(ls, rs), mh = mid(lh, rh);
      let S = ms && mh ? Math.hypot(ms.x - mh.x, ms.y - mh.y) : (ls && rs ? Math.hypot(ls.x - rs.x, ls.y - rs.y) * 1.4 : 0.25 * this.H);
      S = Math.max(S, 0.08 * this.H);
      const bones = [];
      const add = (a, b, g, rad, ext) => {
        if (!a) return;
        let bx = b ? b.x : a.x, by = b ? b.y : a.y;
        if (b && ext) { bx += (b.x - a.x) * ext; by += (b.y - a.y) * ext; }
        bones.push({ ax: a.x, ay: a.y, bx, by, g, r: rad });
      };
      add(P('left_shoulder'), P('left_elbow'), GROUP.leftHand, 0.2 * S); add(P('left_elbow'), P('left_wrist'), GROUP.leftHand, 0.19 * S, 0.35);
      add(P('right_shoulder'), P('right_elbow'), GROUP.rightHand, 0.2 * S); add(P('right_elbow'), P('right_wrist'), GROUP.rightHand, 0.19 * S, 0.35);
      add(P('left_hip'), P('left_knee'), GROUP.leftFoot, 0.24 * S); add(P('left_knee'), P('left_ankle'), GROUP.leftFoot, 0.22 * S, 0.3);
      add(P('right_hip'), P('right_knee'), GROUP.rightFoot, 0.24 * S); add(P('right_knee'), P('right_ankle'), GROUP.rightFoot, 0.22 * S, 0.3);
      // torso bones stop at ~72% of the way to the hips; the pelvis band below belongs to "hips"
      const cut = (a, b) => (a && b ? { x: a.x + (b.x - a.x) * 0.72, y: a.y + (b.y - a.y) * 0.72 } : b);
      if (ms && mh) add(ms, cut(ms, mh), GROUP.torso, 0.45 * S);
      add(ls, cut(ls, lh), GROUP.torso, 0.25 * S); add(rs, cut(rs, rh), GROUP.torso, 0.25 * S); add(ls, rs, GROUP.torso, 0.22 * S);
      add(lh, rh, GROUP.hips, 0.38 * S);
      const nose = P('nose');
      if (nose) add(nose, null, GROUP.head, 0.5 * S);
      return { bones, S, ms, mh };
    }

    buildGroupMap(mask) {
      const m = mask || this.mask;
      const out = new Uint8Array(m.w * m.h).fill(255);
      const { bones } = this._boneSet();
      // fallback torso/hips split for label-only pixels
      let tMin = 1e9, tMax = -1e9;
      const sx = this.W / m.w, sy = this.H / m.h;
      for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) { const l = m.labels[y * m.w + x]; if (l === 12 || l === 13) { if (y < tMin) tMin = y; if (y > tMax) tMax = y; } }
      const hipY = tMin + (tMax - tMin) * 0.72;
      let viaBone = 0, viaLabel = 0;
      for (let y = 0; y < m.h; y++) {
        const ay = (y + 0.5) * sy;
        for (let x = 0; x < m.w; x++) {
          const lab = m.labels[y * m.w + x];
          if (lab === 255) continue;
          const ax = (x + 0.5) * sx;
          let best = 1e9, bg = 255;
          for (let b = 0; b < bones.length; b++) {
            const B = bones[b], vx = B.bx - B.ax, vy = B.by - B.ay, L2 = vx * vx + vy * vy;
            let u = L2 > 1e-6 ? ((ax - B.ax) * vx + (ay - B.ay) * vy) / L2 : 0; u = u < 0 ? 0 : u > 1 ? 1 : u;
            const d = Math.hypot(ax - (B.ax + u * vx), ay - (B.ay + u * vy)) / B.r;
            if (d < best) { best = d; bg = B.g; }
          }
          if (best <= 1.5) { out[y * m.w + x] = bg; viaBone++; }
          else {
            let g = LABEL_TO_GROUP[lab];
            if (g === GROUP.torso && tMax > tMin && y >= hipY) g = GROUP.hips;
            out[y * m.w + x] = g; viaLabel++;
          }
        }
      }
      this.stats.lastBone = viaBone; this.stats.lastLabel = viaLabel;
      return out;
    }
  }


  // ═══════════════════════════════════════════════════════════════════════════
  //  MultiBodyFusion — several dancers at once.
  //  One BodyFusion per person (so every guarantee of the single-person tracker holds per person), plus:
  //   • one shared optical-flow pyramid per frame (the expensive part is computed once)
  //   • pose ↔ person association (identity survives crossings: compared against where each person WAS when the pose was computed)
  //   • people appear when an unmatched, confident pose shows up, and expire when nothing of them is left
  //   • silhouette pixels are assigned to a person first (nearest bone), then to that person's colour group
  //  Group map values are  slot*8 + group  (slot 0 → plain group ids, so single-person code keeps working unchanged).
  // ═══════════════════════════════════════════════════════════════════════════
  const MULTI_DEFAULTS = { maxPeople: 6, matchMax: 1.1, newScore: 0.35, newMinJoints: 6, expireMs: 900, poseLostMs: 1500, jointMin: 0.3, segReacquire: false };

  class MultiBodyFusion {
    constructor(opts) {
      this.cfg = Object.assign({}, DEFAULTS, MULTI_DEFAULTS, opts || {});
      this.W = 0; this.H = 0; this.FW = 0; this.FH = 0; this.fs = 1;
      this.people = []; this.nextId = 1; this.frameId = 0; this.lastT = 0; this.mask = null; this.lastOwners = [];
      this.lockId = null; this.lockState = 'off'; this.lockPos = null; this.lockLostT = 0;   // performer lock: only the locked person is reported
      this._gone = { flowOk: 0, flowTried: 0, poseRejected: 0, poseAccepted: 0, segAssists: 0 };
    }
    configure(o) { Object.assign(this.cfg, o); this.people.forEach(p => p.tr.configure(o)); }
    setSize(W, H) {
      if (W === this.W && H === this.H) return;
      this.W = W; this.H = H;
      this.FW = this.cfg.flowWidth; this.FH = Math.max(24, Math.round(H * this.FW / W)); this.fs = this.FW / W;
      this.people = []; this.mask = null; this.lastOwners = []; this.unlock();
    }
    flowSize() { return { w: this.FW, h: this.FH }; }
    reset() { this.people = []; this.mask = null; this.frameId = 0; this.lastOwners = []; this.unlock(); }
    get peopleCount() { return this.people.length; }
    get stats() {
      const t = Object.assign({}, this._gone);
      this.people.forEach(p => { const s = p.tr.stats; t.flowOk += s.flowOk; t.flowTried += s.flowTried; t.poseRejected += s.poseRejected; t.poseAccepted += s.poseAccepted; t.segAssists += s.segAssists; });
      return t;
    }

    // one pyramid, every person steps on the same frame id
    stepFlow(gray, t) {
      const cfg = this.cfg;
      this.frameId++; this.lastT = t;
      const pyr = (cfg.useFlow && gray) ? buildPyramid(gray, this.FW, this.FH, cfg.levels) : null;
      const shared = { pyr, frameId: this.frameId };
      this.people.forEach(p => p.tr.stepFlow(gray, t, shared));
      this.people = this.people.filter(p => {
        const vis = KP_NAMES.some(n => p.tr.kp[n].visible);
        // a dancer who left keeps "flow support" from the static background, so no pose match for a while also means gone
        const lost = t - p.lastPoseT > cfg.poseLostMs;
        if (vis && !lost) { p.emptySince = null; return true; }
        if (!lost) { if (p.emptySince == null) p.emptySince = t; if (t - p.emptySince <= cfg.expireMs) return true; }
        const s = p.tr.stats; Object.keys(this._gone).forEach(k => { this._gone[k] += s[k] || 0; });   // keep the running totals monotonic
        return false;
      });
      this._lockStep(t);
      return this.frameId;
    }

    // ── performer lock ──
    // lockNearest(x, y): lock to the visible person closest to (x, y) in pixels. Returns the id (or null).
    lockNearest(x, y) {
      let best = null, bd = Infinity;
      this.people.forEach(p => { const i = this._personInfo(p); if (!i.n) return; const d = Math.hypot(i.cx - x, i.cy - y) / i.S; if (d < bd) { bd = d; best = p; } });
      if (!best) return null;
      this.lockId = best.id; this.lockState = 'locked'; this.lockPos = this._personInfo(best); return best.id;
    }
    unlock() { this.lockId = null; this.lockState = 'off'; this.lockPos = null; }
    _lockStep(t) {
      if (this.lockId == null) return;
      const p = this.people.find(q => q.id === this.lockId);
      if (p) { const i = this._personInfo(p); if (i.n) this.lockPos = i; this.lockState = 'locked'; return; }
      // the locked dancer left: wait for someone to appear close to where they were (jump tolerance 3 body lengths, 4 s)
      if (this.lockState !== 'searching') { this.lockState = 'searching'; this.lockLostT = t; }
      this.people.forEach(q => this._lockAdopt(q, t));     // someone may already be standing there
    }
    _lockAdopt(person, t) {
      if (this.lockState !== 'searching' || this.lockId === person.id || !this.lockPos || t - this.lockLostT > 4000) return;
      const i = this._personInfo(person);
      if (Math.hypot(i.cx - this.lockPos.cx, i.cy - this.lockPos.cy) / Math.max(this.lockPos.S, 1) < 3) { this.lockId = person.id; this.lockState = 'locked'; }
    }

    // ── association ──
    _candidate(raw) {
      if (!raw) return null;
      const pts = {}; let n = 0, sum = 0, cx = 0, cy = 0;
      KP_NAMES.forEach(nm => {
        const m = raw[nm] || (raw.keypoints && raw.keypoints.find(k => k.name === nm));
        if (!m) return;
        const c = m.confidence !== undefined ? m.confidence : (m.score || 0);
        if (c >= this.cfg.jointMin) { pts[nm] = { x: m.x, y: m.y, c }; n++; sum += c; cx += m.x; cy += m.y; }
      });
      return n ? { raw, pts, n, avg: sum / n, cx: cx / n, cy: cy / n } : null;
    }
    _scale(p) { return this._personInfo(p).S; }
    _personInfo(p) {
      const bs = p.tr._boneSet();
      let cx = 0, cy = 0, n = 0;
      KP_NAMES.forEach(nm => { const k = p.tr.kp[nm]; if (k.visible) { cx += k.x; cy += k.y; n++; } });
      return { S: bs.S, cx: n ? cx / n : 0, cy: n ? cy / n : 0, n };
    }
    /** mean joint distance (in body-lengths) between a person — as it was when the pose was computed — and a candidate pose */
    _cost(p, c, frameId) {
      const info = this._personInfo(p);
      if (!info.n) return Infinity;
      const h = p.tr._histAt(frameId);
      let sum = 0, cnt = 0;
      for (const nm in c.pts) {
        const ref = h && h.pos[nm] && h.pos[nm][2] ? h.pos[nm] : (p.tr.kp[nm].visible ? [p.tr.kp[nm].x, p.tr.kp[nm].y, 1] : null);
        if (!ref) continue;
        sum += Math.hypot(c.pts[nm].x - ref[0], c.pts[nm].y - ref[1]); cnt++;
      }
      if (cnt >= 2) return (sum / cnt) / info.S;
      return 1.5 * Math.hypot(c.cx - info.cx, c.cy - info.cy) / info.S;     // too little overlap: compare body centres, with a penalty
    }
    /** @param poses array of ml5 poses (any order, any count) computed on frame `frameId` */
    ingestPoses(poses, frameId, t) {
      const cfg = this.cfg;
      const cand = (poses || []).map(r => this._candidate(r)).filter(Boolean);
      const pairs = [];
      cand.forEach((c, ci) => this.people.forEach((p, pi) => { const cost = this._cost(p, c, frameId); if (cost < cfg.matchMax) pairs.push([cost, ci, pi]); }));
      pairs.sort((a, b) => a[0] - b[0]);
      const usedC = new Set(), usedP = new Set();
      pairs.forEach(([, ci, pi]) => {
        if (usedC.has(ci) || usedP.has(pi)) return;
        usedC.add(ci); usedP.add(pi);
        this.people[pi].lastPoseT = t; this.people[pi].tr.ingestPose(cand[ci].raw, frameId, t);
      });
      cand.forEach((c, ci) => {
        if (usedC.has(ci) || this.people.length >= cfg.maxPeople) return;
        if (c.n < cfg.newMinJoints || c.avg < cfg.newScore) return;
        // a pose sitting on top of an existing person that did not match is a duplicate detection, not a new dancer
        const dup = this.people.some(p => { const i = this._personInfo(p); return i.n && Math.hypot(c.cx - i.cx, c.cy - i.cy) < 0.45 * i.S; });
        if (dup) return;
        const tr = new BodyFusion(cfg); tr.setSize(this.W, this.H); tr.frameId = this.frameId; tr.mask = this.mask;
        const person = { id: this.nextId++, tr, emptySince: null, lastPoseT: t };
        this.people.push(person);
        tr.ingestPose(c.raw, frameId, t);
        this._lockAdopt(person, t);
      });
    }

    ingestMask(mask, frameId, t) {
      this.mask = { labels: mask.labels, w: mask.w, h: mask.h, frameId, t };
      this.people.forEach(p => p.tr.ingestMask(mask, frameId, t));
    }
    _maskFresh(t) { return !!this.mask && this.cfg.useSeg && (t - this.mask.t) < this.cfg.maskMaxAgeMs; }
    displacementSince() { return { dx: 0, dy: 0, n: 0 }; }

    /** [{id, pose, tr}] for everybody who currently has at least one visible joint */
    getPeople(t) {
      return this.people.filter(p => this.lockId == null || p.id === this.lockId).map(p => ({ id: p.id, pose: p.tr.getPose(t), tr: p.tr })).filter(x => x.pose.visibleCount > 0);
    }

    /** Silhouette → (person, part). Each pixel goes to the person whose bone is nearest, then to that bone's part;
     *  pixels no bone claims fall back to the BodyPix label of the nearest person. */
    buildGroupMap(mask) {
      const m = mask || this.mask;
      const out = new Uint8Array(m.w * m.h).fill(255);
      const sx = this.W / m.w, sy = this.H / m.h;
      const P = this.people.map(p => {
        const bs = p.tr._boneSet(), info = this._personInfo(p);
        let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
        bs.bones.forEach(b => { x0 = Math.min(x0, b.ax, b.bx); x1 = Math.max(x1, b.ax, b.bx); y0 = Math.min(y0, b.ay, b.by); y1 = Math.max(y1, b.ay, b.by); });
        const pad = 1.7 * bs.S;
        const hipLine = bs.ms && bs.mh ? bs.ms.y + (bs.mh.y - bs.ms.y) * 0.72 : (bs.mh ? bs.mh.y : 1e9);
        return { tr: p.tr, bones: bs.bones, S: bs.S, cx: info.cx, cy: info.cy, n: info.n, x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad, hipLine };
      });
      this.lastOwners = P.map(q => q.tr);
      const live = P.filter(q => q.n && q.bones.length);
      for (let y = 0; y < m.h; y++) {
        const ay = (y + 0.5) * sy;
        for (let x = 0; x < m.w; x++) {
          const lab = m.labels[y * m.w + x];
          if (lab === 255) continue;
          const ax = (x + 0.5) * sx;
          let best = 1e9, bi = -1, bg = 255;
          for (let i = 0; i < P.length; i++) {
            const q = P[i];
            if (!q.n || ax < q.x0 || ax > q.x1 || ay < q.y0 || ay > q.y1) continue;
            for (let b = 0; b < q.bones.length; b++) {
              const B = q.bones[b], vx = B.bx - B.ax, vy = B.by - B.ay, L2 = vx * vx + vy * vy;
              let u = L2 > 1e-6 ? ((ax - B.ax) * vx + (ay - B.ay) * vy) / L2 : 0; u = u < 0 ? 0 : u > 1 ? 1 : u;
              const d = Math.hypot(ax - (B.ax + u * vx), ay - (B.ay + u * vy)) / B.r;
              if (d < best) { best = d; bi = i; bg = B.g; }
            }
          }
          if (bi >= 0 && best <= 1.5) { out[y * m.w + x] = bi * 8 + bg; continue; }
          // fallback: nearest person (in body-lengths), part from the BodyPix label
          let oi = 0, od = 1e9;
          if (live.length) for (let i = 0; i < P.length; i++) { const q = P[i]; if (!q.n) continue; const d = Math.hypot(ax - q.cx, ay - q.cy) / q.S; if (d < od) { od = d; oi = i; } }
          let g = LABEL_TO_GROUP[lab];
          if (g === GROUP.torso && live.length && ay >= P[oi].hipLine) g = GROUP.hips;
          out[y * m.w + x] = oi * 8 + g;
        }
      }
      return out;
    }
  }

  const api = { BodyFusion, MultiBodyFusion, OneEuro, KP_NAMES, GROUP, LABEL_TO_GROUP, buildPyramid, lkTrack, trackPoints, DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BodyFusionLib = api;
})(typeof window !== 'undefined' ? window : globalThis);
