// Diagnostics recorder: sends what the camera detected (and small camera thumbnails) to the
// local server, which writes them to logs/<session>/. Enabled by config.diagnostics.record.
export function startRecorder(app, cfg) {
  const g = app.gesture;
  const session = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const t0 = performance.now();
  let frames = [], cams = [];
  const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
  const POSE = [0, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 23, 24];
  const orig = g.onResult.bind(g);
  g.onResult = (r) => {
    orig(r);
    try {
      const m = g.person || {}, s = g.sig, p = m.found ? r.poses[m.idx] : null;
      frames.push({
        t: r3((performance.now() - t0) / 1000), w: r.w, h: r.h, people: r.poses.length,
        pose: p ? POSE.map((i) => [r3(p[i * 4]), r3(p[i * 4 + 1]), r3(p[i * 4 + 3])]) : null,
        hands: r.hands.map((hh) => Array.from(hh, r3)),
        dnI: r3(m.dnI), src: m.iSrc, hl: m.hl && m.hl.src, hr: m.hr && m.hr.src, hm: m.handsMatched,
        cR: m.crossR ? 1 : 0, cL: m.crossL ? 1 : 0,
        sdn: r3(s.dn), hand: s.hand, cand: s.cand, one: s.oneHand, swipe: s.swipe && s.swipe.dir, swipeAt: s.swipe && r3(s.swipe.at / 1000), join: s.joinedNow ? 1 : 0,
        camFps: r3(g.camFps || 0), shutter: g.shutter || 'auto', ver: app.config.version,
        ...(!g._camInfoLogged && g.cameraInfo ? (g._camInfoLogged = true, { camInfo: g.cameraInfo }) : {}),
        open: r3(app.ia.open), gap: s.gap == null ? null : r3(s.gap),
        raise: m.raise || null, turnDir: s.turnDir || null, headY: r3(g.headY), scale: r3(g.scale),
        target: app.ia.target, yaw: Math.round(app.yaw * 57.3),
      });
    } catch {}
  };
  const c = document.createElement('canvas'); c.width = 240; c.height = 135;
  const ctx = c.getContext('2d');
  setInterval(() => {
    if (g.video.readyState < 2) return;
    ctx.setTransform(-1, 0, 0, 1, 240, 0); // mirrored, like a mirror
    ctx.drawImage(g.video, 0, 0, 240, 135);
    cams.push({ t: (performance.now() - t0) / 1000, d: c.toDataURL('image/jpeg', 0.6) });
  }, 1000 / (cfg.thumbsPerSecond || 2));
  setInterval(() => {
    if (!frames.length && !cams.length) return;
    const body = JSON.stringify({ session, frames, cams });
    frames = []; cams = [];
    fetch('/__log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).catch(() => {});
  }, 2000);
  console.info(`[diagnostics] recording to logs/${session}/`);
}
