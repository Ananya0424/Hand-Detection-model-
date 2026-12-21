// Debug overlay (toggle with D): camera feed, landmarks, wrist points,
// normalised distance graph, gesture state and performance numbers.
const POSE_LINKS = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [15, 17], [15, 19], [16, 18], [16, 20]];

export class DebugView {
  constructor(container, gesture, config) {
    this.g = gesture;
    this.cfg = config;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'debug';
    container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.visible = false;
    this.canvas.style.display = 'none';
    this.info = {};
  }

  toggle(force) {
    this.visible = force ?? !this.visible;
    this.canvas.style.display = this.visible ? 'block' : 'none';
  }

  resize(w, h) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.scale = dpr;
    this.w = w; this.h = h;
  }

  draw(info) {
    if (!this.visible) return;
    const { ctx, g, cfg } = this;
    const s = this.scale;
    ctx.setTransform(s, 0, 0, s, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    const u = this.w / 1080; // layout unit (1 = 1px at 1080 wide)
    const pad = 24 * u;

    // ── camera panel ─────────────────────────────────────────────────────
    const v = g.video;
    const vw = this.w - pad * 2;
    const vh = v.videoWidth ? vw * v.videoHeight / v.videoWidth : vw * 9 / 16;
    const x0 = pad, y0 = pad;
    ctx.save();
    ctx.globalAlpha = 0.9;
    if (cfg.camera.mirror) { ctx.translate(x0 + vw, y0); ctx.scale(-1, 1); } else ctx.translate(x0, y0);
    if (v.videoWidth) ctx.drawImage(v, 0, 0, vw, vh);
    ctx.globalAlpha = 1;
    const r = g.result, p = g.person;
    if (r) {
      const X = (nx) => nx * vw, Y = (ny) => ny * vh;
      r.poses.forEach((pose, idx) => {
        const near = p?.found && idx === p.idx;
        ctx.strokeStyle = near ? 'rgba(0,255,170,0.9)' : 'rgba(255,255,255,0.35)';
        ctx.lineWidth = (near ? 3 : 1.5) * u;
        ctx.beginPath();
        for (const [a, b] of POSE_LINKS) {
          ctx.moveTo(X(pose[a * 4]), Y(pose[a * 4 + 1]));
          ctx.lineTo(X(pose[b * 4]), Y(pose[b * 4 + 1]));
        }
        ctx.stroke();
        if (near) {
          for (const i of [15, 16]) {
            const vis = pose[i * 4 + 3];
            ctx.fillStyle = vis >= cfg.gesture.minWristVisibility ? '#ffdd00' : '#ff4444';
            ctx.beginPath(); ctx.arc(X(pose[i * 4]), Y(pose[i * 4 + 1]), 9 * u, 0, Math.PI * 2); ctx.fill();
          }
        }
      });
      ctx.fillStyle = 'rgba(80,180,255,0.9)';
      for (const hnd of r.hands) {
        for (let i = 0; i < 21; i++) { ctx.beginPath(); ctx.arc(X(hnd[i * 3]), Y(hnd[i * 3 + 1]), 3 * u, 0, Math.PI * 2); ctx.fill(); }
      }
      if (p?.found && p.a) {
        const sx = vw / r.w, sy = vh / r.h;
        const col = g.armed ? '#00ff99' : g.dn != null && g.dn < cfg.gesture.togetherThreshold ? '#ffdd00' : '#ff66cc';
        ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 4 * u;
        ctx.beginPath(); ctx.moveTo(p.a.x * sx, p.a.y * sy); ctx.lineTo(p.b.x * sx, p.b.y * sy); ctx.stroke();
        for (const q of [p.a, p.b]) { ctx.beginPath(); ctx.arc(q.x * sx, q.y * sy, 12 * u, 0, Math.PI * 2); ctx.stroke(); }
      }
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.lineWidth = 1;
    ctx.strokeRect(x0, y0, vw, vh);

    // ── numbers ─────────────────────────────────────────────────────────
    const gc = cfg.gesture;
    const f = (x, d = 2) => (x == null || Number.isNaN(x) ? '—' : x.toFixed(d));
    const lines = [
      ['SHOW', info.showPhase],
      ['GESTURE', `${g.phase}${g.armed ? '  (ARMED)' : ''}`],
      ['distance', `${f(g.dn)}  raw ${f(g.dnRaw)}   together < ${gc.togetherThreshold}   apart > ${gc.apartThreshold}`],
      ['source', `${p?.found ? p.source : 'no person'}   hands matched ${p?.handsMatched ?? 0}/${r?.hands.length ?? 0}   people ${p?.people ?? 0}`],
      ['shoulders', p?.found ? `${f(p.sw, 0)} px (${f(p.swNorm * 100, 1)}% of width)` : '—'],
      ['last trigger', g.lastTrigger ? `speed ${f(g.lastTrigger.speed)} sw/s → strength ${f(g.lastTrigger.strength)}  (${f((performance.now() - g.lastTrigger.t) / 1000, 1)}s ago)` : '—'],
      ['detector', `${g.mode} ${g.delegates ? JSON.stringify(g.delegates) : ''}  pose ${f(g.detMs, 0)} ms  hand ${f(g.handMs, 0)} ms  ${f(g.detFps, 0)} fps`],
      ['render', `${f(info.fps, 0)} fps   ${info.size}`],
      ['signals', g.sig ? `hands ${g.sig.hand || '—'} (now: ${g.sig.cand || 'between / not seen'})  one hand up ${g.sig.oneHand || '—'}  swipe ${g.sig.swipe ? g.sig.swipe.dir : '—'}  joined ${+!!g.sig.joinedNow}  present ${+g.sig.present}` : '—'],
      ['hands', g.sig ? `gap ${f(g.sig.dn, 2)} (${g.sig.src || '—'})  low ${f(g.sig.relLow, 2)}  high ${f(g.sig.relHigh, 2)}  fall ${f(g.sig.fall, 1)}` : '—'],
      ['camera', g.status],
      ['cameras', (g.cameras || []).map((c) => `${c.id === g.cameraId ? '▶' : ' '}${c.label.slice(0, 28)} (${c.score})`).join('  ') || '—'],
    ];
    let y = y0 + vh + 40 * u;
    ctx.font = `${22 * u}px ui-monospace, Consolas, monospace`;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(pad, y - 24 * u, vw, lines.length * 34 * u + 16 * u);
    for (const [k, val] of lines) {
      ctx.fillStyle = '#7fdcff'; ctx.fillText(k, pad + 14 * u, y);
      ctx.fillStyle = '#ffffff'; ctx.fillText(String(val ?? ''), pad + 210 * u, y);
      y += 34 * u;
    }

    // ── distance graph ──────────────────────────────────────────────────
    y += 20 * u;
    const gh = 220 * u, gw = vw, gx = pad, gy = y;
    ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(gx, gy, gw, gh);
    const maxV = Math.max(2, gc.apartThreshold * 1.6);
    const Yv = (val) => gy + gh - (Math.min(val, maxV) / maxV) * gh;
    ctx.setLineDash([8 * u, 6 * u]); ctx.lineWidth = 1.5 * u;
    ctx.strokeStyle = '#ffdd00'; ctx.beginPath(); ctx.moveTo(gx, Yv(gc.togetherThreshold)); ctx.lineTo(gx + gw, Yv(gc.togetherThreshold)); ctx.stroke();
    ctx.strokeStyle = '#ff66cc'; ctx.beginPath(); ctx.moveTo(gx, Yv(gc.apartThreshold)); ctx.lineTo(gx + gw, Yv(gc.apartThreshold)); ctx.stroke();
    ctx.setLineDash([]);
    const now = performance.now();
    ctx.strokeStyle = '#00ffaa'; ctx.lineWidth = 2.5 * u; ctx.beginPath();
    let pen = false;
    for (const h of g.history) {
      const hx = gx + gw - ((now - h.t) / 6000) * gw;
      if (h.dn == null) { pen = false; continue; }
      if (!pen) { ctx.moveTo(hx, Yv(h.dn)); pen = true; } else ctx.lineTo(hx, Yv(h.dn));
    }
    ctx.stroke();
    ctx.fillStyle = '#aaa'; ctx.font = `${18 * u}px ui-monospace, Consolas, monospace`;
    ctx.fillText('hand distance ÷ shoulder width (last 6 s)', gx + 10 * u, gy + 16 * u);
    ctx.fillText('D: debug   Space: test animation', gx + 10 * u, gy + gh + 26 * u);
  }
}
