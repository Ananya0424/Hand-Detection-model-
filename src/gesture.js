// Camera + MediaPipe driver + "hands together → open" gesture state machine.
//
// Events (EventTarget):
//   'trigger' detail: { strength 0..1, speed, origin: {x, y} in screen-normalised coords }
//   'armed'   detail: { armed: boolean }   (hands held together long enough)
//   'status'  detail: { text }             (camera / detector status for the debug view)

// Pose landmark indices
const L_SHOULDER = 11, R_SHOULDER = 12, L_WRIST = 15, R_WRIST = 16;
const L_PINKY = 17, R_PINKY = 18, L_INDEX = 19, R_INDEX = 20;
const L_ELBOW = 13, R_ELBOW = 14;
// Hand landmark indices used for the palm centre
const PALM = [0, 5, 9, 13, 17];

// One-Euro filter (smooth when slow, no lag when fast) + rest lock: a resting hand gives exactly
// the same value every frame until it really moves; leaving rest blends in without a jump.
function steadyRaw(st, x, now, db, I) {
  const minCut = I.filterMinCutoff ?? 1.0, beta = I.filterBeta ?? 3.0, win = I.restMs ?? 300;
  const a = (cut, dt) => 1 / (1 + 1 / (2 * Math.PI * cut * dt));
  const mean = (q) => q.reduce((p, h) => p + h[1], 0) / q.length;
  if (st.f == null) { st.f = x; st.dx = 0; st.t = now; st.raw = [[now, x]]; st.off = 0; st.rest = null; return x; }
  const dt = Math.max(0.005, Math.min(0.25, (now - st.t) / 1000)); st.t = now;
  st.dx += a(I.filterDCutoff ?? 1.0, dt) * ((x - st.f) / dt - st.dx);
  st.f += a(minCut + beta * Math.abs(st.dx), dt) * (x - st.f);
  st.off *= Math.exp(-dt / 0.15);                          // left rest: fade the small offset away (no jump)
  st.raw.push([now, x]); while (st.raw.length > 2 && now - st.raw[0][0] > win) st.raw.shift();
  const jump = db * (I.restJump ?? 1.8);
  if (st.rest != null) {
    const recent = mean(st.raw.slice(-(I.restLeaveFrames ?? 3)));
    if (Math.abs(recent - st.rest) <= db && Math.abs(x - st.rest) <= jump) return st.rest;
    // really moving again: a fast hand moves the drone at once, a slow start blends in without a jump
    st.off = Math.abs(x - st.rest) > jump ? 0 : st.rest - st.f; st.rest = null; st.raw = st.raw.slice(-2);
    return st.f + st.off;
  }
  // resting = no net movement over the window (the detector's noise averages out): lock at the
  // hand's average position, so the drone stops exactly where the hand stopped
  const n = st.raw.length;
  if (n >= 4 && now - st.raw[0][0] >= win * 0.8) {
    const h = n >> 1, trend = Math.abs(mean(st.raw.slice(h)) - mean(st.raw.slice(0, h)));
    if (trend < db * (I.restTrend ?? 0.5)) { st.rest = mean(st.raw); st.f = st.rest; st.off = 0; return st.rest; }
  }
  return st.f + st.off;
}
// final touch: tiny reversals (detector noise during a slow move) are swallowed, so the drone never
// twitches backwards; a real change of direction passes after outBacklash (≈3° of turn)
function steady(st, x, now, db, I) {
  const v = steadyRaw(st, x, now, db, I), bw = I.outBacklash ?? 0.015;
  if (st.y == null || st.rest == null && Math.abs(v - st.y) > 1) st.y = v;
  else if (v > st.y + bw) st.y = v - bw;
  else if (v < st.y - bw) st.y = v + bw;
  return st.y;
}

export class GestureInput extends EventTarget {
  constructor(config) {
    super();
    this.cfg = config;
    this.g = config.gesture;
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('aria-hidden', 'true');
    // Never shown, but kept in the DOM so the browser keeps decoding frames.
    Object.assign(this.video.style, { position: 'fixed', left: '-10px', top: '-10px', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none' });
    document.body.appendChild(this.video);

    this.mode = 'starting';        // 'worker' | 'main' | 'starting' | 'failed'
    this.delegates = null;
    this.pending = false;
    this.lastSent = 0;
    this.lastFrameAt = 0;
    this.busy = false;

    // gesture state
    this.phase = 'IDLE';            // IDLE | TOGETHER | ARMED | SEPARATING | BUSY | NO_PERSON
    this.armed = false;
    this.dnRaw = null;
    this.dn = null;
    this.lastT = 0;
    this.lastSeen = 0;
    this.togetherSince = 0;
    this.lastTogether = null;       // { t, dn, origin }
    this.leftAt = 0;

    // debug / metrics
    this.result = null;
    this.person = null;
    this.detMs = 0;
    this.handMs = 0;
    this.slots = [];
    this.lastHands = null;
    this.detFps = 0;
    this.lastTrigger = null;
    this.sig = { present: false, together: false, apart: false, raised: false, aboveChest: false, down: true, raisedTogetherSince: null, downSince: null, hand: null, cand: null, oneHand: null, track: [], swipe: null };
    this.history = [];              // [{t, dn}] for the debug graph
    this.status = 'starting camera…';
  }

  // ── public ────────────────────────────────────────────────────────────────
  async start() {
    await this.startCamera();
    await this.startDetector();
    this.pump();
    // Watchdogs: restart the camera if frames stop arriving, and the detector
    // worker if a frame never comes back.
    setInterval(() => {
      const now = performance.now();
      // camera stall = video time stops advancing while the page is visible (rVFC pauses in background tabs)
      if (this.video.currentTime !== this.lastVideoTime) { this.lastVideoTime = this.video.currentTime; this.videoProgressAt = now; }
      const track = this.stream?.getVideoTracks()[0];
      if (this.stream && document.visibilityState === 'visible' && (track?.readyState === 'ended' || now - (this.videoProgressAt || now) > 5000)) {
        this.videoProgressAt = now;
        this.setStatus('camera stalled, restarting…');
        this.restartCamera();
      }
      const stuck = (this.slots || []).some((x) => x.worker && x.pending && now - x.lastSent > 10000);
      if (stuck) {
        this.setStatus('detector stalled, restarting workers…');
        this.slots.forEach((x) => x.worker?.terminate());
        this.slots = [];
        this.mode = 'starting';
        this.startDetector();
      }
    }, 2000);
  }

  setBusy(busy) {
    this.busy = busy;
    if (busy) {
      this.setPhase('BUSY');
      this.setArmed(false);
    } else {
      this.setPhase('IDLE');
      this.lastTogether = null;
    }
  }

  // ── camera ────────────────────────────────────────────────────────────────
  /** Scores a camera by its name using config.camera rules (higher = better). */
  scoreCamera(label) {
    const c = this.cfg.camera;
    const l = (label || '').toLowerCase();
    let score = 0;
    (c.preferredLabels || []).forEach((p, i) => { if (p && l.includes(p.toLowerCase())) score = Math.max(score, 1000 - i * 10); });
    if ((c.avoidLabels || []).some((a) => a && l.includes(a.toLowerCase()))) score -= 2000;
    if (c.preferExternal && /integrated|built-in|internal|facetime/.test(l)) score -= 50;
    if (c.facing === 'front' && /facing back|back camera|rear/.test(l)) score -= 300;
    if (c.facing === 'back' && /facing front|front camera|user/.test(l)) score -= 300;
    if (c.facing === 'front' && /facing front|front camera/.test(l)) score += 20;
    return score;
  }

  /** Lists cameras with scores, best first. Labels need camera permission, so call after getUserMedia. */
  async rankCameras() {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    return devices.map((d) => ({ id: d.deviceId, label: d.label || '(no name)', score: this.scoreCamera(d.label) }))
      .sort((a, b) => b.score - a.score);
  }

  async startCamera() {
    const c = this.cfg.camera;
    const facingMode = c.facing === 'back' ? 'environment' : 'user';
    const constraints = (deviceId) => ({
      audio: false,
      video: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : (c.facing ? { facingMode } : {})),
        width: { ideal: c.width }, height: { ideal: c.height }, frameRate: { ideal: c.frameRate },
      },
    });
    try {
      // Open any camera first (this grants permission and reveals camera names) ...
      let stream = await navigator.mediaDevices.getUserMedia(constraints());
      // ... then switch to the best-scoring camera if it isn't the one we got.
      this.cameras = await this.rankCameras();
      const best = this.cameras[0];
      const current = stream.getVideoTracks()[0].getSettings().deviceId;
      if (best && best.id && best.id !== current) {
        stream.getTracks().forEach((t) => t.stop());
        try {
          stream = await navigator.mediaDevices.getUserMedia(constraints(best.id));
        } catch (err) {
          console.warn(`[camera] could not open "${best.label}", using default`, err);
          stream = await navigator.mediaDevices.getUserMedia(constraints());
        }
      }
      console.info('[camera] available:', this.cameras.map((x) => `${x.label} (${x.score})`).join(', '));
      this.stream = stream;
      const track = stream.getVideoTracks()[0];
      this.cameraId = track.getSettings().deviceId;
      track.addEventListener('ended', () => this.restartCamera());
      this.video.srcObject = stream;
      await this.video.play();
      this.lastFrameAt = performance.now();
      const s = track.getSettings();
      this.cameraName = track.label;
      // what the camera can do (exposure = the main cause of motion blur), for the camera view and the recording
      try {
        const c = track.getCapabilities ? track.getCapabilities() : {};
        const pick = (o) => Object.fromEntries(['exposureMode', 'exposureTime', 'exposureCompensation', 'brightness', 'frameRate'].filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
        this.cameraInfo = { size: `${s.width}x${s.height}`, askedFps: s.frameRate, caps: pick(c), now: pick(s) };
      } catch { this.cameraInfo = null; }
      this.track = track;
      if (this.cfg.camera.fastShutterMs) this.setFastShutter(true);
      this.setStatus(`camera: ${track.label} ${s.width}x${s.height}@${Math.round(s.frameRate || 0)}`);
      this.watchDevices();
    } catch (err) {
      this.setStatus(`camera error: ${err.name || err}`);
      console.error('[camera]', err);
      setTimeout(() => this.restartCamera(), c.restartDelayMs);
    }
  }

  /** Switches cameras when a better one is plugged in (or the current one disappears). */
  watchDevices() {
    if (this.watchingDevices || !this.cfg.camera.switchOnPlug) return;
    this.watchingDevices = true;
    navigator.mediaDevices.addEventListener('devicechange', async () => {
      const ranked = await this.rankCameras();
      this.cameras = ranked;
      const best = ranked[0];
      const cur = ranked.find((x) => x.id === this.cameraId);
      if (best && (!cur || best.score > cur.score)) {
        this.setStatus(`switching camera to ${best.label}…`);
        this.restartCamera();
      }
    });
  }

  restartCamera() {
    if (this.restarting) return;
    this.restarting = true;
    try { this.stream?.getTracks().forEach((t) => t.stop()); } catch {}
    this.stream = null;
    setTimeout(async () => {
      await this.startCamera();
      this.restarting = false;
    }, this.cfg.camera.restartDelayMs);
  }

  // ── detector ──────────────────────────────────────────────────────────────
  //  Preferred: two workers (pose, hand) that each run at their own pace, so the
  //  pose signal never waits for the hand model. Fallbacks: one worker running
  //  both models, then the main thread.
  async startDetector() {
    const v = this.cfg.vision;
    const baseUrl = new URL('..', import.meta.url).href;
    this.slots = [];
    if (v.useWorker && typeof OffscreenCanvas !== 'undefined') {
      const layouts = v.parallelWorkers !== false ? [[['pose'], ['hand']], [['pose', 'hand']]] : [[['pose', 'hand']]];
      for (const layout of layouts) {
        try {
          const slots = await Promise.all(layout.map((tasks) => this.startWorker(baseUrl, tasks)));
          this.slots = slots;
          this.delegates = Object.assign({}, ...slots.map((x) => x.delegates));
          this.mode = slots.length > 1 ? 'workers x2' : 'worker';
          this.setStatus(`MediaPipe ready (${this.mode}, ${JSON.stringify(this.delegates)})`);
          return;
        } catch (err) {
          console.warn(`[vision] worker layout ${JSON.stringify(layout)} failed:`, err);
        }
      }
    }
    try {
      this.setStatus('loading MediaPipe (main thread)…');
      const { createDetectors } = await import('./vision-core.js');
      const det = await createDetectors(v, baseUrl, (text) => this.setStatus(`MediaPipe (main): ${text}`));
      this.slots = [{ tasks: ['pose', 'hand'], main: det, pending: false, lastSent: 0 }];
      this.delegates = det.delegates;
      this.mode = 'main';
      this.setStatus(`MediaPipe ready (main thread, ${JSON.stringify(this.delegates)})`);
    } catch (err) {
      this.mode = 'failed';
      this.setStatus(`MediaPipe failed: ${err.message || err}`);
      console.error('[vision]', err);
    }
  }

  startWorker(baseUrl, tasks) {
    this.setStatus(`loading MediaPipe (${tasks.join('+')})…`);
    return new Promise((resolve, reject) => {
      const w = new Worker(new URL('./vision-worker.js', import.meta.url), { type: 'module' });
      const slot = { tasks, worker: w, pending: false, lastSent: 0 };
      const timeout = setTimeout(() => { w.terminate(); reject(new Error('worker init timeout')); }, 45000);
      w.onerror = (e) => { clearTimeout(timeout); w.terminate(); reject(new Error(e.message || 'worker error')); };
      w.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'ready') {
          clearTimeout(timeout);
          slot.delegates = m.delegates;
          w.onerror = (err) => console.error('[vision worker]', err);
          resolve(slot);
        } else if (m.type === 'stage') {
          this.setStatus(`MediaPipe (${tasks.join('+')}): ${m.text}`);
        } else if (m.type === 'error') {
          clearTimeout(timeout);
          w.terminate();
          reject(new Error(m.message));
        } else if (m.type === 'result') {
          slot.pending = false;
          this.onSlotResult(slot, m);
        } else if (m.type === 'frameError') {
          slot.pending = false;
          console.warn('[vision worker] frame error', m.message);
        }
      };
      w.postMessage({ type: 'init', config: this.cfg.vision, baseUrl, tasks });
    });
  }

  /** Short exposure = less blur on moving hands (picture a bit darker). Only if the camera allows it. */
  async setFastShutter(on) {
    const t = this.track, c = t?.getCapabilities ? t.getCapabilities() : {};
    if (!t || !(c.exposureMode || []).includes('manual') || !c.exposureTime) { this.shutter = 'auto (camera has no manual exposure)'; return; }
    try {
      if (on) {
        const ms = this.cfg.camera.fastShutterMs, et = Math.min(c.exposureTime.max, Math.max(c.exposureTime.min, ms * 10)); // Chrome units: 100 µs
        const adv = { exposureMode: 'manual', exposureTime: et };
        if (c.brightness && this.cfg.camera.fastShutterBrightness != null) adv.brightness = Math.min(c.brightness.max, this.cfg.camera.fastShutterBrightness);
        await t.applyConstraints({ advanced: [adv] });
        this.shutter = `fast ${(et / 10).toFixed(1)} ms`;
      } else {
        await t.applyConstraints({ advanced: [{ exposureMode: 'continuous', ...(c.brightness ? { brightness: 0 } : {}) }] });
        this.shutter = 'auto';
      }
    } catch (err) { this.shutter = `auto (${err.name || err})`; }
  }

  pump() {
    const minGap = 1000 / this.cfg.vision.maxFps;
    const onFrame = () => {
      schedule();
      const tNow = performance.now();
      if (this.lastFrameAt) this.camFps = (this.camFps || 0) + ((1000 / Math.max(1, tNow - this.lastFrameAt)) - (this.camFps || 0)) * 0.1;
      this.lastFrameAt = tNow;
      const v = this.video;
      if (!v.videoWidth || this.mode === 'starting' || this.mode === 'failed') return;
      const w = v.videoWidth, h = v.videoHeight;
      for (const slot of this.slots) {
        const now = performance.now();
        const gap = slot.tasks.length === 1 && slot.tasks[0] === 'hand' ? 1000 / (this.cfg.vision.handMaxFps || this.cfg.vision.maxFps) : minGap;
        if (slot.pending || now - slot.lastSent < gap - 2) continue;
        slot.lastSent = now;
        slot.pending = true;
        if (slot.main) {
          try {
            const r = slot.main.detect(v, now);
            slot.pending = false;
            this.onSlotResult(slot, { timestamp: now, w, h, ...r });
          } catch (err) { slot.pending = false; console.warn('[vision] frame failed', err); }
        } else {
          createImageBitmap(v).then((bitmap) => {
            slot.worker.postMessage({ type: 'frame', bitmap, timestamp: now, w, h }, [bitmap]);
          }).catch((err) => { slot.pending = false; console.warn('[vision] frame failed', err); });
        }
      }
    };
    const schedule = () => {
      if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) this.video.requestVideoFrameCallback(onFrame);
      else setTimeout(onFrame, 1000 / this.cfg.camera.frameRate);
    };
    schedule();
  }

  /** Hand-only results are kept; pose results drive the analysis, joined with recent hands. */
  onSlotResult(slot, m) {
    const hasPose = slot.tasks.includes('pose');
    const hasHand = slot.tasks.includes('hand');
    if (hasHand) {
      this.lastHands = { hands: m.hands, ts: m.timestamp };
      this.handMs += ((m.handMs ?? 0) - this.handMs) * 0.2;
    }
    if (hasPose) this.lastPose = { poses: m.poses, w: m.w, h: m.h, ts: m.timestamp, ms: m.poseMs ?? m.ms };
    const V = this.cfg.vision;
    if (hasHand && !hasPose) {
      // hands drive the updates (they move fast); the body comes from the latest body result
      const lp = this.lastPose;
      if (lp && m.timestamp - lp.ts <= (V.poseMaxAgeMs ?? 400)) this.onResult({ poses: lp.poses, hands: m.hands, w: m.w, h: m.h, timestamp: m.timestamp, ms: m.handMs ?? m.ms });
      return;
    }
    if (!hasPose) return;
    let hands = m.hands;
    if (!hasHand) {
      const lh = this.lastHands;
      // hand results are flowing: they already trigger the updates
      if (lh && m.timestamp - lh.ts <= (V.handMaxAgeMs ?? 160)) return;
      hands = [];
    }
    this.onResult({ ...m, hands, ms: m.poseMs ?? m.ms });
  }

  // ── analysis ──────────────────────────────────────────────────────────────
  onResult(r) {
    const now = performance.now();
    if (this.lastResultAt) this.detFps += ((1000 / Math.max(1, now - this.lastResultAt)) - this.detFps) * 0.1;
    this.lastResultAt = now;
    this.detMs += (r.ms - this.detMs) * 0.2;
    this.result = r;
    const m = this.measure(r);
    this.person = m;
    this.update(m, now);
    this.updateSignals(m, now);
  }

  /** Picks the nearest person and measures their normalised hand distance. */
  measure({ poses, hands, w, h }) {
    const g = this.g;
    const P = (a, i) => ({ x: a[i * 4] * w, y: a[i * 4 + 1] * h, v: a[i * 4 + 3] });
    // nearest person = widest shoulders in pixels
    let best = null;
    poses.forEach((p, idx) => {
      const ls = P(p, L_SHOULDER), rs = P(p, R_SHOULDER);
      const sw = Math.hypot(ls.x - rs.x, ls.y - rs.y);
      if (!best || sw > best.sw) best = { idx, sw, pose: p };
    });
    if (!best || best.sw / w < g.minShoulderWidth) {
      // body briefly lost (very close, blur) but hands visible: keep going with the last body size/position
      const lb = this.lastBody;
      if (hands.length && lb && performance.now() - lb.at < (this.cfg.interactive?.handsOnlyMs ?? 2000)) {
        const r = this.readHands(hands, lb, w, h, null);
        const none = { src: 'none', rel: Infinity };
        return { found: true, handsOnly: true, people: poses.length, sw: lb.sw, swNorm: lb.sw / w, dn: null, source: 'hands-only',
          handsMatched: 0, hl: none, hr: none, relHigh: Infinity, relLow: Infinity, midX: lb.midX, dirL: lb.dirL, ...r };
      }
      return { found: false, people: poses.length };
    }

    const p = best.pose, sw = best.sw;
    const shoulderY = (P(p, L_SHOULDER).y + P(p, R_SHOULDER).y) / 2;
    const lw = P(p, L_WRIST), rw = P(p, R_WRIST);
    const avg = (...pts) => ({ x: pts.reduce((s, q) => s + q.x, 0) / pts.length, y: pts.reduce((s, q) => s + q.y, 0) / pts.length });
    // While armed, accept wrists even if they leave the frame: opening the arms wide near the
    // camera pushes the wrists out of view, and Pose still estimates where they are.
    const minVis = this.phase === 'ARMED' || this.phase === 'SEPARATING' ? 0 : g.minWristVisibility;
    const wristsOk = lw.v >= minVis && rw.v >= minVis;
    const posePalmL = avg(lw, P(p, L_PINKY), P(p, L_INDEX));
    const posePalmR = avg(rw, P(p, R_PINKY), P(p, R_INDEX));

    // assign detected hands to this person by proximity to either pose wrist
    const matched = [];
    for (const hnd of hands) {
      const palm = avg(...PALM.map((i) => ({ x: hnd[i * 3] * w, y: hnd[i * 3 + 1] * h })));
      const wr = { x: hnd[0] * w, y: hnd[1] * h };
      const dist = Math.min(Math.hypot(wr.x - lw.x, wr.y - lw.y), Math.hypot(wr.x - rw.x, wr.y - rw.y));
      if (dist < g.handMatchRadius * sw) matched.push({ palm, dist, wr });
    }
    matched.sort((a, b) => a.dist - b.dist);

    let d = null, source = 'none', a = null, b = null;
    if (matched.length >= 2) {
      a = matched[0].palm; b = matched[1].palm;
      d = Math.hypot(a.x - b.x, a.y - b.y);
      source = 'hands';
    } else if (wristsOk) {
      // Hand Landmarker often sees one blob when palms touch: fall back to pose wrists.
      a = posePalmL; b = posePalmR;
      d = Math.hypot(a.x - b.x, a.y - b.y);
      source = matched.length === 1 ? 'pose+1hand' : 'pose';
    }
    const mid = a ? { x: (a.x + b.x) / 2 / w, y: (a.y + b.y) / 2 / h } : null;
    // ── interactive-mode signals ──
    // Each hand: a detected hand near the wrist (most reliable), else the pose palm if the
    // wrist is visible. A wrist Pose can't see is usually hanging below the frame → "down",
    // unless its estimate is out at the side and high (arms opened wide close to the camera).
    const I = this.cfg.interactive || {};
    const lsx = P(p, L_SHOULDER).x, rsx = P(p, R_SHOULDER).x;
    const handAt = (wrist, posePalm) => {
      let best = null;
      for (const mm of matched) {
        const dd = Math.hypot(mm.wr.x - wrist.x, mm.wr.y - wrist.y);
        if (!best || dd < best.dd) best = { dd, mm };
      }
      if (best && best.dd < g.handMatchRadius * sw * 0.7) return { ...best.mm.palm, src: 'hand', rel: (best.mm.palm.y - shoulderY) / sw };
      if (wrist.v >= (I.wristVisibility ?? 0.5)) return { ...posePalm, src: 'pose', rel: (posePalm.y - shoulderY) / sw };
      const rel = (wrist.y - shoulderY) / sw;
      const outSide = wrist.x < 0 || wrist.x > w;
      if (outSide && rel < (I.chestLine ?? 0.5) && wrist.y < h) return { ...posePalm, src: 'guess', rel };
      return { x: wrist.x, y: wrist.y, src: 'none', rel: Infinity };
    };
    const hl = handAt(lw, posePalmL), hr = handAt(rw, posePalmR);
    let dnI = null, iSrc = 'none';
    if (matched.length >= 2) { dnI = d / sw; iSrc = 'hands'; }
    else if (hl.src !== 'none' && hr.src !== 'none') { dnI = Math.hypot(hl.x - hr.x, hl.y - hr.y) / sw; iSrc = hl.src + '+' + hr.src; }
    if (matched.length === 1 && (dnI == null || dnI < 1.0)) {
      // Palms pressed together often show up as ONE hand: if it sits between the shoulders
      // and the pose wrists agree they're close (or one wrist is lost), call it joined.
      const pm = matched[0].palm, minX = Math.min(lsx, rsx) - 0.25 * sw, maxX = Math.max(lsx, rsx) + 0.25 * sw;
      const wristGap = Math.hypot(lw.x - rw.x, lw.y - rw.y) / sw;
      // both pose wrists must be near the blob: one raised hand with the other one down is NOT joined
      const near = (q) => Math.hypot(q.x - pm.x, q.y - pm.y) / sw < 0.6;
      if (pm.x > minX && pm.x < maxX && wristGap < 0.8 && near(lw) && near(rw)) { dnI = Math.min(dnI ?? 0.3, 0.3); iSrc = 'one-blob'; }
    }
    // Crossing: a hand past the body's centre line toward the other side (pose labels are the
    // person's own left/right; dirL points from the right shoulder to the left one in the image).
    const noseP = P(p, 0),
      // centre: the nose when the face is visible (reliable), else between the shoulders.
      // A camera facing the person always sees their LEFT at larger x in the raw image.
      midX = noseP.v > 0.5 ? noseP.x : (lsx + rsx) / 2, dirL = this.cfg.interactive?.rawLeftIsPlusX === false ? -1 : 1, cross = (I.crossLine ?? 0.2) * sw;
    const crossR = hr.src !== 'none' && (hr.x - midX) * dirL > cross;   // right hand on the left side
    const crossL = hl.src !== 'none' && (midX - hl.x) * dirL > cross;   // left hand on the right side
    // ── hand-detector-first reading (pose wrists are unreliable when the person is close) ──
    const nose = P(p, 0);
    // stomach line: hands below it (hanging at the lower body) are ignored
    const hipL = P(p, 23), hipR = P(p, 24), hipY = (hipL.y + hipR.y) / 2;
    const lowY = Math.min(hipL.v, hipR.v) >= 0.5 && hipY > shoulderY + 0.5 * sw
      ? shoulderY + (I.stomachFrac ?? 0.7) * (hipY - shoulderY) : shoulderY + (I.stomachLine ?? 1.1) * sw;
    const body = { sw, midX, dirL, shoulderY, lowY, noseY: nose.y, noseV: nose.v, at: performance.now() };
    this.lastBody = body;
    let single, raise, raisePt, gapX = null;
    let anyUp = false, allDown = false, lowHands = false;
    ({ dnI, iSrc, single, raise, raisePt, anyUp = false, allDown = false, lowHands = false, gapX = null } = this.readHands(hands, body, w, h, {
      elbowL: P(p, L_ELBOW), elbowR: P(p, R_ELBOW), shL: P(p, L_SHOULDER), shR: P(p, R_SHOULDER),
      lw, rw, posePalmL, posePalmR,
    }));
    // body-model wrists: they keep following the arms when moving hands blur and the hand
    // detector loses them. Sideways gap in shoulder widths, only with both arms up at chest level.
    const wv = I.wristGapVisibility ?? 0.6, wristLow = lowY;   // only with both wrists above the stomach
    const wristGapX = lw.v >= wv && rw.v >= wv && lw.y < wristLow && rw.y < wristLow ? Math.abs(lw.x - rw.x) / sw : null;
    return {
      hl, hr, dnI, gapX, wristGapX, iSrc, crossR, crossL, midX, dirL, single, raise, raisePt, anyUp, allDown, lowHands,
      relHigh: Math.min(hl.rel, hr.rel), relLow: Math.max(hl.rel, hr.rel),
      found: true, people: poses.length, idx: best.idx, sw, swNorm: sw / w,
      dn: d == null ? null : d / sw, source, handsMatched: matched.length,
      a, b, mid, lw, rw, wristsOk,
    };
  }

  /** Open/closed reading from the hand detector. `pose` (optional) adds the elbow and wrist fallbacks. */
  readHands(hands, body, w, h, pose) {
    const I = this.cfg.interactive || {};
    const { midX, dirL } = body;
    const avg = (...pts) => ({ x: pts.reduce((a, q) => a + q.x, 0) / pts.length, y: pts.reduce((a, q) => a + q.y, 0) / pts.length });
    // Scale: the body model's shoulder width can be badly wrong up close, so when hands are visible
    // use their palm length (wrist → middle knuckle ≈ 0.4 shoulder widths) as the ruler instead.
    const palms = hands.map((hnd) => ({
      ...avg(...PALM.map((i) => ({ x: hnd[i * 3] * w, y: hnd[i * 3 + 1] * h }))),
      len: Math.hypot((hnd[0] - hnd[27]) * w, (hnd[1] - hnd[28]) * h),
    }));
    let sw = body.sw;
    const bigPalms = palms.filter((q) => q.len >= Math.max(...palms.map((z) => z.len)) * (I.minHandSizeRatio ?? 0.65));
    if (bigPalms.length) {
      const handSw = bigPalms.reduce((a, q) => a + q.len, 0) / bigPalms.length / (I.palmToShoulder ?? 0.4);
      if (handSw > 0) sw = handSw;
    }
    this.scale = sw;
    // only hands within arm's reach of this person (arm ≈ 1.8 shoulder widths + half the shoulders)
    // hands of people farther back look smaller: drop hands much smaller than the biggest one,
    // and (when the body model's size is usable) hands far too small for this person
    const maxLen = Math.max(0, ...palms.map((q) => q.len));
    const minLen = Math.max(maxLen * (I.minHandSizeRatio ?? 0.65), (body.sw || 0) * (I.palmToShoulder ?? 0.4) * (I.minHandVsBody ?? 0.4));
    const near = palms.filter((pm) => pm.len >= minLen && Math.abs(pm.x - midX) < (I.reachX ?? 2.6) * sw && (body.noseV < 0.5 || pm.y > body.noseY - 3 * sw));
    // hands below the stomach (hanging at the lower body) don't count at all
    const det = body.lowY == null ? near : near.filter((pm) => pm.y < body.lowY);
    const lowHands = body.lowY != null && det.length === 0 && (near.length > 0
      || (!!pose && pose.lw.v >= 0.5 && pose.rw.v >= 0.5 && pose.lw.y > body.lowY && pose.rw.y > body.lowY));
    if (det.length) this.lastHandAt = performance.now();
    // ── one hand raised above the head → turn that way ──
    // head line: a little above the nose (or well above the shoulders if the face isn't seen)
    const headY = body.noseV > 0.5 ? body.noseY - (I.aboveHeadMargin ?? 0.35) * sw : body.shoulderY - 1.3 * sw;
    // both body-model wrists next to a hand (when it sees them) = palms joined, not one hand
    const wristsNear = (pp) => {
      if (!pose || Math.min(pose.lw.v, pose.rw.v) < (I.blobWristVisibility ?? 0.5)) return null; // unknown
      const far = Math.max(Math.hypot(pose.lw.x - pp.x, pose.lw.y - pp.y), Math.hypot(pose.rw.x - pp.x, pose.rw.y - pp.y)) / sw;
      return far <= (I.blobWristMax ?? 0.6);
    };
    // a raised hand is this person's only if one of their elbows is up and next to it
    // (a bystander's raised hand is far from the visitor's elbows, which stay down)
    const ownRaised = (pm) => {
      if (!pose) return true;
      const shY = (pose.shL.y + pose.shR.y) / 2;
      const ok = [pose.elbowL, pose.elbowR].filter((e) => e.v >= (I.raiseElbowVisibility ?? 0.3));
      if (!ok.length) return true;                       // elbows not seen: can't check
      return ok.some((e) => Math.hypot(e.x - pm.x, e.y - pm.y) / sw <= (I.raiseElbowDist ?? 1.5) && e.y < shY + (I.raiseElbowBelowShoulder ?? 0.6) * sw);
    };
    let raise = null, raisePt = null;
    const up = det.filter((pm) => pm.y < headY && ownRaised(pm));
    // joined palms overhead show BOTH wrists up there; if the other wrist isn't seen it's down → one raised hand
    const joinedOverhead = up.length === 1 && det.length === 1 && (wristsNear(up[0]) ?? false);
    if (up.length === 1 && det.length <= 2 && !joinedOverhead) {
      // which hand: it is on the person's own side of the body when raised overhead
      raise = ((up[0].x - midX) * dirL > 0) ? 'left' : 'right';
      // follow ONE point: the body model's wrist of that arm when it is seen (steady), else the hand.
      // Switching between hand and wrist would look like a jump of the hand.
      // the wrist nearest to the hand (the hand may have crossed the middle of the body)
      const dist = (q) => Math.hypot(q.x - up[0].x, q.y - up[0].y) / sw;
      const pw = pose ? [pose.lw, pose.rw].filter((q) => q.v >= (I.dragWristVisibility ?? 0.5)).sort((p1, p2) => dist(p1) - dist(p2))[0] : null;
      raisePt = pw && dist(pw) < 1.2
        ? { x: pw.x * dirL, sw, src: 'wrist' } : { x: up[0].x * dirL, sw, src: 'hand' };
    } else if (!up.length && pose) {
      // hand detector missed it: the body model's wrists are reliable for an arm straight up
      const vis = I.raiseWristVisibility ?? 0.5;
      const lUp = pose.lw.v >= vis && pose.lw.y < headY, rUp = pose.rw.v >= vis && pose.rw.y < headY;
      if (lUp !== rUp) { raise = lUp ? 'left' : 'right'; raisePt = { x: (lUp ? pose.lw.x : pose.rw.x) * dirL, sw, src: 'wrist' }; }
    }
    this.headY = headY;
    // evidence for the sticky turning mode: is any of this person's hands/wrists above the head,
    // or are they clearly down? (blurred / unseen frames are neither, and keep the mode as it is)
    const wv = I.raiseWristMinVisibility ?? 0.3, below = headY + (I.downMargin ?? 0.3) * sw;
    const poseUp = pose ? [pose.lw, pose.rw].filter((q) => q.v >= wv && q.y < headY).length : 0;
    const anyUp = !!raise || up.length > 0 || poseUp > 0;
    // "down" needs BOTH hands seen below the head (one hand at the chest while the raised one is
    // just not detected is not down)
    const poseDown = pose ? [pose.lw, pose.rw].filter((q) => q.v >= 0.5 && q.y > below) : [];
    const detDown = det.filter((pm) => pm.y > below);
    const otherDown = detDown.length === 1 && poseDown.some((q) => Math.hypot(q.x - detDown[0].x, q.y - detDown[0].y) / sw > 0.6);
    const allDown = !anyUp && ((detDown.length >= 2) || poseDown.length === 2 || otherDown);
    const R = (o) => ({ ...o, raise, raisePt, anyUp, allDown, lowHands });
    if (raise) return R({ dnI: null, gapX: null, iSrc: 'raised', single: null });  // turning: ignore the other hand
    const U = (pp) => ((pp.x - midX) * dirL) / sw;                    // + = toward the person's left
    if (det.length >= 2) {
      const [hi, lo] = det[0].y < det[1].y ? [det[0], det[1]] : [det[1], det[0]];
      const dnI = Math.hypot(hi.x - lo.x, hi.y - lo.y) / sw;
      const gapX = Math.abs(hi.x - lo.x) / sw;            // sideways only: lifting one hand doesn't count as opening
      // one hand clearly lower (resting) → the higher one can swipe
      const single = (lo.y - hi.y) / sw > (I.lowHandGap ?? 0.8) ? { x: hi.x, y: hi.y, u: U(hi) } : null;
      return R({ dnI, gapX, iSrc: 'hands', single });
    }
    if (det.length === 1) {
      const pp = det[0], off = U(pp);
      if (pose) {
        // the other arm raised and out to the side (its hand may be outside the frame) → arms open
        const otherElbow = off > 0 ? pose.elbowR : pose.elbowL, otherSh = off > 0 ? pose.shR : pose.shL;
        const otherOut = otherElbow.v > 0.6 && (otherElbow.y - body.shoulderY) / sw < (I.elbowUpLine ?? 0.35)
          && Math.abs(otherElbow.x - midX) > Math.abs(otherSh.x - midX) + 0.3 * sw;
        if (otherOut && Math.abs(off) > 0.5) return R({ dnI: 2.0, gapX: 2.0, iSrc: 'hand+elbow', single: null });
      }
      const single = { x: pp.x, y: pp.y, u: off };
      // palms together look like ONE hand in the middle. When the body model can see both wrists,
      // they must both be next to it (one hand with the other arm down is not "joined").
      let bothWristsNear = true;
      if (pose && Math.min(pose.lw.v, pose.rw.v) >= (I.blobWristVisibility ?? 0.5)) {
        const far = Math.max(Math.hypot(pose.lw.x - pp.x, pose.lw.y - pp.y), Math.hypot(pose.rw.x - pp.x, pose.rw.y - pp.y)) / sw;
        bothWristsNear = far <= (I.blobWristMax ?? 0.6);
      }
      if (Math.abs(off) < (I.blobCenter ?? 0.45) && bothWristsNear && !raise) return R({ dnI: 0.3, iSrc: 'one-blob', single });
      return R({ dnI: null, iSrc: 'one-hand', single });
    }
    if (pose && performance.now() - (this.lastHandAt ?? -1e9) > (I.poseAfterHandMs ?? 1500)
      && pose.lw.v >= (I.poseOnlyVisibility ?? 0.75) && pose.rw.v >= (I.poseOnlyVisibility ?? 0.75)) {
      return R({ dnI: Math.hypot(pose.posePalmL.x - pose.posePalmR.x, pose.posePalmL.y - pose.posePalmR.y) / sw, iSrc: 'pose', single: null });
    }
    return R({ dnI: null, iSrc: 'none', single: null });
  }

  /** Continuous signals for the interactive mode (read by main.js every frame). */
  updateSignals(m, now) {
    const I = this.cfg.interactive, s = this.sig;
    const dt = s.t ? Math.max(0.005, Math.min(0.2, (now - s.t) / 1000)) : 1 / 30; s.t = now;
    if (m.found) s.lastSeen = now;
    s.present = now - (s.lastSeen ?? -1e9) < I.lostMs;
    const since = (flag, key) => { if (flag) s[key] ??= now; else s[key] = null; };
    if (!m.found && now - (s.lastSeen ?? -1e9) < I.dropoutMs) return; // brief detection dropout: keep the last signals
    if (!m.found) {
      s.together = s.apart = s.raised = s.aboveChest = false; s.dn = null; s.cand = null; s.turn = null; s.oneHand = null; s.track = []; s.joinedNow = false; s.raiseCand = null; s.dragX = null;
      if (now - (s.upLast ?? -1e9) > (I.raiseKeepMs ?? 1500)) { s.turnDir = null; s.raiseMode = false; s.dragging = false; s.raising = false; } if (!s.present) s.hand = null;
      if (!s.present) { s.down = true; s.afterRaise = false; s.raiseMode = false; }   // person gone: next visitor starts fresh
      since(false, 'raisedTogetherSince'); since(false, 'apartSince'); since(s.down, 'downSince');
      return;
    }
    // light smoothing of the hand gap, never stale: lost → null at once
    const k = 1 - Math.exp(-(dt * 1000) / I.smoothingMs);
    const lone = m.iSrc === 'one-blob' || m.iSrc === 'one-hand';   // a single detected hand: no real gap
    if (lone) s.dn = null;
    else if (m.dnI == null) { if (now - (s.gapSeen ?? -1e9) > I.dropoutMs) s.dn = null; }
    else { s.gapSeen = now; s.dn = s.dn == null ? m.dnI : s.dn + (m.dnI - s.dn) * k; }
    s.src = m.iSrc;
    // vertical speed of the lower hand (shoulder widths / s, + = moving down)
    const low = Number.isFinite(m.relLow) ? m.relLow : null;
    s.fall = low != null && s.prevLow != null ? s.fall + ((low - s.prevLow) / dt - s.fall) * Math.min(1, dt / 0.12) : 0;
    s.prevLow = low;
    s.relHigh = m.relHigh; s.relLow = m.relLow;
    const dn = s.dn;
    // joined: enter below joinThreshold, leave above 1.4× (hysteresis)
    if (dn == null) s.together = false;
    else if (dn < I.joinThreshold) s.together = true;
    else if (dn > I.joinThreshold * 1.4) s.together = false;
    s.raised = m.relLow < I.raiseLine;
    s.aboveChest = m.relLow < I.chestLine;
    // apart counts only with both hands up, not sinking: lowering the arms also spreads them
    const apartNow = dn != null && dn > I.apartThreshold && s.aboveChest && s.fall < I.maxFallSpeed;
    since(apartNow, 'apartSince');
    s.apart = s.apartSince != null && now - s.apartSince >= I.apartHoldMs;
    s.down = m.relHigh > I.downLine || (m.hl.src === 'none' && m.hr.src === 'none');
    since(s.raised && s.together, 'raisedTogetherSince');
    since(s.down, 'downSince');
    // open / closed for the drone, at any height. Between the two thresholds nothing changes,
    // and a new state must hold for holdMs, so quick or jerky movements don't flip it back and forth.
    let raw = m.iSrc === 'one-blob' ? 'closed' : dn == null ? null : dn < I.joinThreshold ? 'closed' : dn > I.apartThreshold ? 'open' : null;
    // single-hand speed (shoulder widths / s): a moving lone hand is a swipe, not joined palms
    const single = m.single;
    // net movement over the last ~0.4 s (frame-to-frame jitter of the detector cancels out)
    s.singleHist = single ? (s.singleHist || []).concat({ t: now, u: single.u }).filter((q) => now - q.t <= 400) : [];
    const h0 = s.singleHist[0];
    s.singleSpeed = h0 && now - h0.t >= 150 ? Math.abs(single.u - h0.u) / ((now - h0.t) / 1000) : 0;
    if (m.iSrc === 'one-blob' && (s.singleSpeed > I.blobMaxSpeed || now - (s.swipe ? s.swipe.at : -1e9) < I.blobAfterSwipeMs)) raw = null;
    // unknown frames don't restart the timer; only the opposite state does (or a long gap)
    if (raw) { s.rawAt = now; if (raw !== s.cand) { s.cand = raw; s.candSince = now; s.candBlob = m.iSrc === 'one-blob'; s.candHits = 0; s.candFrames = 0; } }
    else if (now - (s.rawAt ?? -1e9) > I.dropoutMs) s.cand = null;
    if (s.cand) { s.candFrames++; if (raw === s.cand) s.candHits++; }
    // confirmed when held long enough AND seen in most frames (noise poking over a line doesn't count)
    const heldRaw = s.cand && now - s.candSince >= (s.cand === 'open' ? I.openHoldMs : s.candBlob ? I.blobHoldMs : I.closeHoldMs)
      && s.candHits >= (I.minAgreement ?? 0.6) * s.candFrames;
    if (heldRaw && s.cand !== s.hand) s.hand = s.cand;
    // swipe: one hand down, the other one moves sideways quickly → a full turn that way.
    // Position is measured from the body's centre in shoulder widths, + = toward the person's left.
    // turning: one hand held above the head → s.turnDir ('left' / 'right') while it stays up
    const rz = m.raise || null;
    if (rz !== s.raiseCand) { s.raiseCand = rz; s.raiseSince = now; }
    // sticky turning mode: starts as soon as a hand is above the head; ends only when the hands are
    // clearly seen down for lowerHoldMs (or nothing at all is seen for raiseKeepMs). Blurred or missed
    // frames keep it on, so the drone stays closed and the other hand stays ignored.
    if (m.anyUp) { s.upLast = now; s.raiseMode = true; s.lowSince = null; }
    else if (s.raiseMode) {
      if (m.allDown) s.lowSince ??= now; else s.lowSince = null;
      if ((s.lowSince != null && now - s.lowSince >= (I.lowerHoldMs ?? 300)) || now - (s.upLast ?? -1e9) > (I.raiseKeepMs ?? 1500)) {
        s.raiseMode = false; s.lowSince = null;
        s.afterRaise = true; s.gap = null; s.gapF = null;   // hand lowered: back to the original position, forget the old gap
      }
    }
    if (rz && now - s.raiseSince >= I.raiseHoldMs) s.turnDir = rz;
    else if (!s.raiseMode) s.turnDir = null;
    s.joinedNow = heldRaw && s.cand === 'closed';           // palms together right now → face the front
    // ── touch-screen style signals ──
    // gap between the hands, steadied: smooth when slow, instant when fast, frozen when the hands rest
    const deadZone = (v) => {
      if (s.gap === 0 || !s.gapF) s.gapF = {};
      return steady(s.gapF, v, now, I.gapDeadband ?? 0.08, I);
    };
    // gap: how far apart the hands are (shoulder widths); joined palms seen as one hand = 0
    if (m.iSrc === 'one-blob' && raw === 'closed') { s.blobRun = (s.blobRun || 0) + 1; if (s.blobRun >= (I.blobFrames ?? 2)) s.gap = 0; }
    else {
      s.blobRun = 0;
      // estimate of the hand gap from the wrists (fitted on real recordings: hand ≈ 1.65·wrist − 0.77)
      const est = m.wristGapX == null ? null : (I.wristToHandA ?? 1.65) * m.wristGapX + (I.wristToHandB ?? -0.77);
      if (m.gapX != null) {
        s.gapXSeen = now; s.gx = m.gapX; s.gap = deadZone(s.gx);
        // remember how far the estimate is off for this person, so switching sources doesn't jump
        if (est != null) s.wristOff = s.wristOff == null ? m.gapX - est : s.wristOff + (m.gapX - est - s.wristOff) * 0.2;
      } else if (est != null && m.iSrc !== 'raised' && m.iSrc !== 'one-blob') {
        // hands lost for a moment (blur while moving): follow the wrists
        const g2 = Math.max(0, est + (s.wristOff ?? 0));
        s.gapXSeen = now; s.gx = g2; s.gap = deadZone(s.gx); s.gapFromWrists = true;
      }
    }
    if (m.gapX != null) s.gapFromWrists = false;
    if (m.gapX == null && (m.wristGapX == null || m.iSrc === 'raised')) s.gx = null;
    // nothing seen for a while: hands that vanished WIDE apart went out of the picture (keep it open);
    // hands that vanished near the body were joined out of sight or dropped (→ original)
    if (now - (s.gapXSeen ?? -1e9) > (I.gapHoldMs ?? 1500) && s.gap !== 0 && !(s.gap != null && s.gap >= (I.keepOpenGap ?? 1.5))) s.gap = null;
    // hands hanging below the stomach: not detected → original position at once (no "keep open")
    s.handsLow = !!m.lowHands;
    if (s.handsLow) { s.gap = null; s.gx = null; s.gapF = null; }
    s.raising = !!m.raise || !!s.turnDir || !!s.raiseMode; // a hand up: turning mode (drone closed, other hand ignored)
    if (s.raising) s.afterRaise = false;
    // after turning: stay in the original position until the hands come together; spreading them then opens it
    else if (s.afterRaise && s.gap != null && s.gap <= (I.afterRaiseRelease ?? 0.8)) s.afterRaise = false;
    // drag: while one hand is held up, how far it moved sideways since the last frame
    // (+ = toward the person's right, in shoulder widths)
    s.dragging = !!s.turnDir;
    if (s.dragging && m.raisePt) {
      // one fixed scale for the whole turn (the measured size changes when the detector switches)
      if (s.dragX == null) s.dragSw = m.raisePt.sw;
      const x = m.raisePt.x / s.dragSw, src = m.raisePt.src || 'hand';
      // start, a different tracking point (hand ↔ wrist) or a detector swap: re-anchor, the drone doesn't move
      if (s.dragX == null || src !== s.dragSrc || Math.abs(x - s.dragX) > (I.dragJump ?? 1.5)) {
        s.dragSrc = src; s.dragF = {}; s.dragOut = steady(s.dragF, x, now, I.dragDeadband ?? 0.06, I);
      } else {
        // steadied hand position: smooth when slow, instant when fast, exactly still when the hand rests
        const out = steady(s.dragF, x, now, I.dragDeadband ?? 0.06, I);
        s.dragAccum = (s.dragAccum || 0) - (out - s.dragOut);   // image +x·dirL = person's left, so left→right is negative
        s.dragOut = out;
      }
      s.dragX = x;
    } else if (!s.dragging) s.dragX = null;           // hand lost for a moment: keep the reference
  }

  update(m, now) {
    const g = this.g;
    const dt = this.lastT ? Math.min(0.2, (now - this.lastT) / 1000) : 1 / 30;
    this.lastT = now;

    if (!m.found || m.dn == null) {
      this.dnRaw = null;
      // Hands vanished right after starting to separate: they opened out of view → trigger.
      if (!this.busy && this.phase === 'SEPARATING' && this.dn != null && this.dn > g.togetherThreshold) {
        this.check(Math.max(this.dn, g.apartThreshold + 0.01), now, m, true);
        this.pushHistory(now, null);
        return;
      }
      if (now - this.lastSeen > g.lostTrackingMs) {
        this.dn = null;
        if (!this.busy) { this.setPhase(m.found ? 'IDLE' : 'NO_PERSON'); this.setArmed(false); }
      }
      this.pushHistory(now, null);
      return;
    }
    this.lastSeen = now;
    this.dnRaw = m.dn;
    const alpha = 1 - Math.exp(-(dt * 1000) / g.smoothingMs);
    this.dn = this.dn == null ? m.dn : this.dn + (m.dn - this.dn) * alpha;
    const dn = this.dn;
    this.pushHistory(now, dn);

    if (this.busy) return;
    if (dn < g.togetherThreshold) this.lastTogether = { t: now, dn, origin: m.mid };

    switch (this.phase) {
      case 'NO_PERSON':
      case 'IDLE':
        this.setArmed(false);
        if (dn < g.togetherThreshold) { this.togetherSince = now; this.setPhase('TOGETHER'); }
        break;
      case 'TOGETHER':
        if (dn >= g.togetherThreshold) this.setPhase('IDLE');
        else if (now - this.togetherSince >= g.togetherHoldMs) { this.setPhase('ARMED'); this.setArmed(true); }
        break;
      case 'ARMED':
        if (dn >= g.togetherThreshold) { this.leftAt = now; this.setPhase('SEPARATING'); this.check(dn, now, m); }
        break;
      case 'SEPARATING':
        this.check(dn, now, m);
        break;
    }
  }

  check(dn, now, m, lostView = false) {
    const g = this.g;
    if (dn < g.togetherThreshold) { this.setPhase('ARMED'); return; }
    if (dn > g.apartThreshold) {
      // average separation speed since the hands were last together
      const lt = this.lastTogether || { t: this.leftAt, dn: g.togetherThreshold, origin: m.mid };
      // speed from real measurements only (a lost view uses the last measured dn)
      const speed = ((lostView ? this.dn : dn) - lt.dn) / Math.max(0.03, ((lostView ? this.lastSeen : now) - lt.t) / 1000);
      const strength = clamp01((speed - g.speedForMinBurst) / (g.speedForMaxBurst - g.speedForMinBurst));
      const o = lt.origin || m?.mid || { x: 0.5, y: 0.6 };
      const origin = { x: this.cfg.camera.mirror ? 1 - o.x : o.x, y: o.y };
      this.lastTrigger = { t: now, speed, strength };
      this.setPhase('IDLE');
      this.setArmed(false);
      this.dispatchEvent(new CustomEvent('trigger', { detail: { strength, speed, origin } }));
      return;
    }
    if (now - this.leftAt > g.separationWindowMs) { this.setPhase('IDLE'); this.setArmed(false); }
  }

  setPhase(p) { this.phase = p; }
  setArmed(a) {
    if (a === this.armed) return;
    this.armed = a;
    this.dispatchEvent(new CustomEvent('armed', { detail: { armed: a } }));
  }
  setStatus(text) {
    this.status = text;
    console.info('[gesture]', text);
    this.dispatchEvent(new CustomEvent('status', { detail: { text } }));
  }
  pushHistory(t, dn) {
    this.history.push({ t, dn });
    while (this.history.length && t - this.history[0].t > 6000) this.history.shift();
  }
}

function clamp01(x) { return Math.max(0, Math.min(1, x)); }
