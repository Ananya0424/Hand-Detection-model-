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

    // ── what the interactive mode uses, drawn on the camera image ───────
    const I = cfg.interactive || {}, S = g.sig || {};
    const f = (x, d = 2) => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(d));
    if (r && p?.found && p.midX != null) {
      const sx = vw / r.w, sy = vh / r.h, sw = g.scale || p.sw;
      // camera image is mirrored on screen: raw x → screen x
      const SX = (px) => (cfg.camera.mirror ? x0 + vw - px * sx : x0 + px * sx);
      const cx = SX(p.midX);
      // which screen direction is the person's LEFT
      const leftDir = Math.sign(SX(p.midX + p.dirL * sw) - cx) || -1;
      // head line: one hand above it turns the drone
      if (g.headY != null) {
        const hy = y0 + g.headY * sy, active = S.turnDir;
        ctx.fillStyle = active ? 'rgba(255,140,0,0.30)' : 'rgba(255,140,0,0.10)';
        ctx.fillRect(x0, y0, vw, Math.max(0, hy - y0));
        ctx.strokeStyle = '#ffb347'; ctx.lineWidth = 3 * u; ctx.beginPath(); ctx.moveTo(x0, hy); ctx.lineTo(x0 + vw, hy); ctx.stroke();
        ctx.fillStyle = '#ffb347'; ctx.font = `bold ${24 * u}px system-ui`; ctx.textAlign = 'center';
        ctx.fillText('raise ONE hand above this line, then move it sideways', x0 + vw / 2, Math.max(y0 + 28 * u, hy - 10 * u));
      }
      const rearm = 0;
      // centre line
      ctx.strokeStyle = 'rgba(0,255,170,0.8)'; ctx.setLineDash([10 * u, 8 * u]); ctx.lineWidth = 2 * u;
      ctx.beginPath(); ctx.moveTo(cx, y0); ctx.lineTo(cx, y0 + vh); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = '#00ffaa'; ctx.font = `${20 * u}px system-ui`; ctx.fillText('body centre', cx, y0 + vh - 12 * u);
      ctx.textAlign = 'left';
      // detected hands (palm centres): blue = seen, orange = the hand that turns the drone, yellow = palms together
      for (const hnd of r.hands) {
        let px = 0, py = 0; for (const i of [0, 5, 9, 13, 17]) { px += hnd[i * 3] * r.w / 5; py += hnd[i * 3 + 1] * r.h / 5; }
        const isSingle = p.single && Math.hypot(px - p.single.x, py - p.single.y) < 2;
        const col = p.iSrc === 'one-blob' ? '#ffdd00' : isSingle ? '#ff8c00' : '#3aa0ff';
        ctx.strokeStyle = col; ctx.lineWidth = 5 * u;
        ctx.beginPath(); ctx.arc(SX(px), y0 + py * sy, 26 * u, 0, Math.PI * 2); ctx.stroke();
      }
    }
    if (!r || !p?.found) {
      ctx.fillStyle = 'rgba(255,60,60,0.9)'; ctx.font = `bold ${34 * u}px system-ui`; ctx.textAlign = 'center';
      ctx.fillText('NO PERSON DETECTED', x0 + vw / 2, y0 + vh / 2); ctx.textAlign = 'left';
    }

    // ── status (big, plain words) ────────────────────────────────────────
    const nHands = r ? r.hands.length : 0;
    const srcText = { hands: 'two hands', 'one-blob': 'one hand in the middle = PALMS JOINED', 'one-hand': 'one hand (can turn the drone)',
      'hand+elbow': 'one hand + other arm out = OPEN', pose: 'body model only', none: 'no hands' }[p?.iSrc] || (p?.found ? 'no hands' : '—');
    const yawN = ((info.yawDeg % 360) + 360) % 360;
    const u0 = S.oneHand && p?.single ? p.single.u : null;
    const lines = [
      ['DRONE', `${info.open > 0.995 ? 'FULLY OPEN' : info.open < 0.005 ? 'CLOSED (original)' : 'OPEN ' + Math.round(info.open * 100) + '%'}   (facing ${f(yawN, 0)}°)`, '#ffffff'],
      ['HANDS', `${nHands} seen · ${srcText}`, nHands ? '#7fff9f' : '#ff7070'],
      ['STATE', `hand gap ${S.gap == null ? '—' : f(S.gap)}   (closed ≤ ${I.gapClosed}, fully open ≥ ${I.gapOpen})${S.gap === 0 ? '  · palms joined' : ''}`, '#ffffff'],
      ['TURN', S.dragging ? 'hand raised: move it left / right and the drone turns with it' : p?.raise ? 'hand above head… (hold it)' : 'raise ONE hand above your head, then move it sideways to turn', '#ffb347'],
      ['VERSION', `${this.cfg.version || '?'}`, '#7fdcff'],
      ['CAMERA', `${p?.found ? `you fill ${f(p.swNorm * 100, 0)}% of the width${p.handsOnly ? ' (body lost, hands only)' : ''}` : 'no person'} · camera ${f(g.camFps || 0, 0)} fps, shutter ${g.shutter || 'auto'} (F) · updates ${f(g.detFps, 0)}/s · hands ${f(g.handMs, 0)} ms`, '#aaaaaa'],
    ];
    let y = y0 + vh + 44 * u;
    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    ctx.fillRect(pad, y - 30 * u, vw, lines.length * 46 * u + 20 * u);
    ctx.textBaseline = 'middle';
    for (const [k, val, col] of lines) {
      ctx.font = `bold ${26 * u}px system-ui`; ctx.fillStyle = '#7fdcff'; ctx.fillText(k, pad + 16 * u, y);
      ctx.font = `${26 * u}px system-ui`; ctx.fillStyle = col; ctx.fillText(String(val), pad + 150 * u, y);
      y += 46 * u;
    }
    ctx.font = `${20 * u}px system-ui`; ctx.fillStyle = '#888';
    ctx.fillText('D: hide   ← →: test turn   Space: open/close', pad + 16 * u, y + 4 * u);
  }
}
