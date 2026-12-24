import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import config from '../config.js';
import { GestureInput } from './gesture.js';
import { Burst, Dust } from './burst.js';
import { DebugView } from './debug.js';

const TL = config.timeline;
const FR = config.framing;
const stageEl = document.getElementById('stage');
const hintEl = document.getElementById('hint');
const hintTextEl = document.getElementById('hint-text');
const loaderEl = document.getElementById('loader');

// ── renderer ────────────────────────────────────────────────────────────────
// Theme follows the background colour: dark (light-emitting burst + bloom, for black
// holograms) or light (for white backgrounds, e.g. transparent-LCD Holoboxes).
const bgColor = new THREE.Color(config.display.background);
const LIGHT = config.display.theme === 'light' || (config.display.theme !== 'dark' && bgColor.getHSL({}).l > 0.5);
document.documentElement.style.setProperty('--bg', `#${bgColor.getHexString()}`);
document.body.classList.toggle('light', LIGHT);

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.setClearColor(config.display.background, 1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = config.display.toneMappingExposure;
stageEl.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(config.display.background);
const camera = new THREE.PerspectiveCamera(FR.fov, config.display.aspect, 0.05, 200);

// studio lighting: soft room reflections + key / fill / two rims / top
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = config.lighting.environmentIntensity;
for (const name of ['key', 'fill', 'rimL', 'rimR', 'top']) {
  const l = config.lighting[name];
  const light = new THREE.DirectionalLight(l.color, l.intensity);
  light.position.set(...l.pos);
  scene.add(light);
}

// post-processing: MSAA scene target → bloom → tone mapping/sRGB
const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
const B = config.display.bloom;
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), B.strength, B.radius, B.threshold);
composer.addPass(bloom);
composer.addPass(new OutputPass());

// ── layout: letterbox to 9:16 ───────────────────────────────────────────────
let viewW = 1, viewH = 1;
function resize() {
  const aspect = config.display.aspect;
  const W = window.innerWidth, H = window.innerHeight;
  if (W / H > aspect) { viewH = H; viewW = Math.round(H * aspect); } else { viewW = W; viewH = Math.round(W / aspect); }
  stageEl.style.width = `${viewW}px`;
  stageEl.style.height = `${viewH}px`;
  // 'auto': render at least at 2× (supersampling = sharp edges and details even on a 1× screen),
  // but keep the drawing size within what the graphics card handles comfortably
  const dpr = window.devicePixelRatio || 1;
  let pr = config.display.pixelRatio === 'auto' ? Math.max(config.display.minRenderScale ?? 2, Math.min(3, dpr)) : config.display.pixelRatio;
  const maxPx = config.display.maxRenderPixels ?? 9e6;
  if (viewW * viewH * pr * pr > maxPx) pr = Math.max(1, Math.sqrt(maxPx / (viewW * viewH)));
  renderer.setPixelRatio(pr);
  renderer.setSize(viewW, viewH);
  if (!LIGHT) { composer.setPixelRatio(pr); composer.setSize(viewW, viewH); }
  camera.aspect = viewW / viewH;
  camera.updateProjectionMatrix();
  stageEl.style.setProperty('--u', `${viewW / 1080}px`);
  debug?.resize(viewW, viewH);
}

// ── scene graph for the drone ───────────────────────────────────────────────
//  pivot (fly-in/out, spin) → turntable (slow yaw swing) → fit (scale + centre) → gltf
const pivot = new THREE.Group();
const turntable = new THREE.Group();
const fit = new THREE.Group();
pivot.add(turntable);
turntable.add(fit);
scene.add(pivot);
pivot.visible = false;

// soft contact shadow under the drone (light theme): grounds it on a white background
const shadow = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(0,0,0,1)'); grd.addColorStop(0.45, 'rgba(0,0,0,0.45)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0, toneMapped: false }));
  m.rotation.x = -Math.PI / 2;
  m.renderOrder = -1;
  m.visible = LIGHT && config.display.contactShadow !== false;
  scene.add(m);
  return m;
})();

let mixer, hoverAction, explodeAction, assemblyAction = null;
let hoverBounds, explodeSamples, explodeDuration, assemblySamples = [], tableBones = [];
let shadowFloorY = -0.3;
let gltfData = null;
const _origin = new THREE.Vector3();
let shadowFade = 1;

async function loadModel() {
  const gltf = await new GLTFLoader().loadAsync(config.model.url, (e) => {
    if (e.total) loaderEl.style.setProperty('--p', (e.loaded / e.total).toFixed(3));
  });
  const model = gltf.scene;
  model.rotation.set(config.model.rotation.x, config.model.rotation.y, config.model.rotation.z);
  fit.add(model);

  model.traverse((o) => {
    if (o.isMesh) {
      o.frustumCulled = false; // skinned parts move far from their bind pose in exploded view
      const m = o.material;
      if (m.map) m.map.anisotropy = renderer.capabilities.getMaxAnisotropy();
    }
  });

  mixer = new THREE.AnimationMixer(model);
  const clip = (n) => {
    const c = gltf.animations.find((a) => a.name === n);
    if (!c) throw new Error(`animation "${n}" not found; have: ${gltf.animations.map((a) => a.name).join(', ')}`);
    return c;
  };
  hoverAction = mixer.clipAction(clip(config.model.clips.hover));
  explodeAction = mixer.clipAction(clip(config.model.clips.explode));
  explodeAction.setLoop(THREE.LoopOnce, 1);
  explodeAction.clampWhenFinished = true;
  explodeDuration = explodeAction.getClip().duration;
  const asmClip = gltf.animations.find((x) => x.name === (config.model.clips.assembly || 'step_by_step'));
  if (asmClip && (TL.sequence || []).includes('assembly')) {
    assemblyAction = mixer.clipAction(asmClip);
    assemblyAction.setLoop(THREE.LoopOnce, 1);
    assemblyAction.clampWhenFinished = true;
    TL.assembly.end = Math.min(TL.assembly.end, asmClip.duration);
  }

  measureModel(model);
  return gltf;
}

// ── measuring the skinned drone (so framing never cuts parts off) ───────────
const _v = new THREE.Vector3();
function skinnedMeshes(root) {
  const list = [];
  root.traverse((o) => { if (o.isMesh) list.push(o); });
  return list;
}
function measureBounds(meshes, stride, cx = 0, cz = 0, xMin = -Infinity) {
  scene.updateMatrixWorld(true);
  const b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity, rXZ: 0 };
  for (const m of meshes) {
    const pos = m.geometry.attributes.position;
    if (m.isSkinnedMesh) m.skeleton.update();
    for (let i = 0; i < pos.count; i += stride) {
      _v.fromBufferAttribute(pos, i);
      if (m.isSkinnedMesh) m.applyBoneTransform(i, _v);
      _v.applyMatrix4(m.matrixWorld);
      if (_v.x < xMin) continue; // e.g. skip the parts layout table of step_by_step
      if (_v.x < b.minX) b.minX = _v.x; if (_v.x > b.maxX) b.maxX = _v.x;
      if (_v.y < b.minY) b.minY = _v.y; if (_v.y > b.maxY) b.maxY = _v.y;
      if (_v.z < b.minZ) b.minZ = _v.z; if (_v.z > b.maxZ) b.maxZ = _v.z;
      const r = Math.hypot(_v.x - cx, _v.z - cz);
      if (r > b.rXZ) b.rXZ = r;
    }
  }
  return b;
}
function poseAt(action, t) {
  mixer.stopAllAction();
  action.reset().play();
  action.time = t;
  mixer.update(0);
}
function measureModel(model) {
  const t0 = performance.now();
  const meshes = skinnedMeshes(model);
  const total = meshes.reduce((s, m) => s + m.geometry.attributes.position.count, 0);
  const stride = Math.max(1, Math.ceil(total / 30000));

  // 1) assembled pose → centre and normalise to 1 unit ("drone size")
  poseAt(hoverAction, 0);
  const a = measureBounds(meshes, stride);
  const size = Math.max(a.maxX - a.minX, a.maxY - a.minY, a.maxZ - a.minZ);
  const s = 1 / size;
  fit.scale.setScalar(s);
  fit.position.set(-(a.minX + a.maxX) / 2 * s, -(a.minY + a.maxY) / 2 * s, -(a.minZ + a.maxZ) / 2 * s);

  // 2) hover: union over the whole clip
  const hd = hoverAction.getClip().duration;
  hoverBounds = null;
  for (let i = 0; i <= 12; i++) {
    poseAt(hoverAction, (hd * i) / 12);
    hoverBounds = unionBounds(hoverBounds, measureBounds(meshes, stride * 2));
  }
  // 3) exploded_view: per-sample extents
  explodeSamples = [];
  for (let i = 0; i <= FR.boundsSamples; i++) {
    const t = (explodeDuration * i) / FR.boundsSamples;
    poseAt(explodeAction, t);
    explodeSamples.push({ t, ...measureBounds(meshes, stride) });
  }
  // 4) step_by_step: the drone being built (parts still on the layout table are ignored)
  assemblySamples = [];
  if (assemblyAction) {
    const A = TL.assembly;
    for (let i = 0; i <= 60; i++) {
      const t = A.start + ((A.end - A.start) * i) / 60;
      poseAt(assemblyAction, t);
      const b = measureBounds(meshes, stride, 0, 0, A.layoutXMin);
      if (Number.isFinite(b.minY)) assemblySamples.push({ t, ...b });
    }
  }
  // 5) which parts wait on the layout table, and when each one starts moving
  tableBones = [];
  if (assemblyAction) {
    const A = TL.assembly;
    const bones = [...new Set(meshes.flatMap((m) => (m.isSkinnedMesh ? m.skeleton.bones : [])))];
    const leafish = bones.filter((b) => !b.children.some((c) => c.isBone));
    poseAt(assemblyAction, A.start);
    scene.updateMatrixWorld(true);
    const start = leafish.map((b) => b.getWorldPosition(new THREE.Vector3()));
    const depart = leafish.map(() => Infinity);
    const p = new THREE.Vector3();
    for (let t = A.start; t <= A.end; t += 0.25) {
      poseAt(assemblyAction, t);
      scene.updateMatrixWorld(true);
      leafish.forEach((b, i) => {
        if (depart[i] !== Infinity) return;
        if (b.getWorldPosition(p).distanceTo(start[i]) > 0.004) depart[i] = t;
      });
    }
    leafish.forEach((b, i) => {
      if (start[i].x < A.layoutXMin && start[i].y < A.layoutYMax) tableBones.push({ bone: b, depart: depart[i] });
    });
    console.info(`[model] step_by_step: ${tableBones.length} parts start on the layout table`);
  }
  mixer.stopAllAction();
  const maxR = Math.max(...explodeSamples.map((b) => b.rXZ));
  shadowFloorY = Math.min(hoverBounds.minY, ...explodeSamples.map((b) => b.minY)) - 0.08;
  console.info(`[model] ${meshes.length} meshes, ${total} verts, stride ${stride}; measured in ${(performance.now() - t0).toFixed(0)} ms. ` +
    `hover rXZ ${hoverBounds.rXZ.toFixed(2)} h ${(hoverBounds.maxY - hoverBounds.minY).toFixed(2)}; exploded max rXZ ${maxR.toFixed(2)}`);
}
function unionBounds(a, b) {
  if (!a) return { ...b };
  return {
    minX: Math.min(a.minX, b.minX), maxX: Math.max(a.maxX, b.maxX),
    minY: Math.min(a.minY, b.minY), maxY: Math.max(a.maxY, b.maxY),
    minZ: Math.min(a.minZ, b.minZ), maxZ: Math.max(a.maxZ, b.maxZ),
    rXZ: Math.max(a.rXZ, b.rXZ),
  };
}

// Camera distance + look-at height that fit a vertical cylinder (radius rXZ, any yaw,
// so turning/spinning never clips) inside the portrait frame from the configured elevation.
// A circle of radius r seen from distance D spans a half-angle asin(r / D), so D = r / sin(halfFov).
const elev = THREE.MathUtils.degToRad(FR.elevationDeg);
function fitFor(b) {
  const halfV = THREE.MathUtils.degToRad(FR.fov) / 2;
  const halfH = Math.atan(Math.tan(halfV) * camera.aspect);
  const r = b.rXZ;
  const halfY = (b.maxY - b.minY) / 2;
  // vertical: the cylinder's top/bottom discs tilt into view by r*sin(elev)
  const effV = halfY * Math.cos(elev) + r * Math.sin(elev);
  const dV = effV / Math.tan(halfV) + r * Math.cos(elev);
  const dH = r / Math.sin(halfH);
  return { dist: Math.max(dV, dH) * FR.margin, y: (b.minY + b.maxY) / 2 };
}
const cam = { dist: 5, y: 0 };
function framingTarget() {
  if (showPhase === 'explode' && explodeSamples) {
    // union of the parts' extent over [now, now + lookAhead] of clip time
    const t = explodeAction.time;
    const t1 = t + FR.lookAhead * Math.max(0.2, TL.explodeTimeScale);
    let u = { ...hoverBounds };
    for (const smp of explodeSamples) if (smp.t >= t - 0.05 && smp.t <= t1) u = unionBounds(u, smp);
    return fitFor(u);
  }
  if (INTERACTIVE && (ia.active || ia.target === 'exploded') && explodeSamples) {
    const t = ia.clipT, la = FR.lookAhead * IA.explodeSpeed;
    let u = { ...hoverBounds };
    for (const smp of explodeSamples) if (smp.t >= t - la && smp.t <= t + la) u = unionBounds(u, smp);
    return fitFor(u);
  }
  if (showPhase === 'assembly' && assemblySamples.length) {
    const t = assemblyAction.time;
    const t1 = t + FR.lookAhead * AS.timeScale;
    let u = { ...hoverBounds };
    for (const smp of assemblySamples) if (smp.t >= t - 0.5 && smp.t <= t1) u = unionBounds(u, smp);
    return fitFor(u);
  }
  if (showPhase === 'tricks') {
    // rolling/flipping: allow for the tilted silhouette and the climb
    const b = { ...hoverBounds, rXZ: hoverBounds.rXZ * TR.inflate };
    return { ...fitFor(b), y: (hoverBounds.minY + hoverBounds.maxY) / 2 };
  }
  return fitFor(hoverBounds);
}
function updateCamera(dt, snap = false) {
  const tgt = framingTarget();
  const k = snap ? 1 : 1 - Math.exp(-dt / FR.smoothing);
  // zoom out quickly, zoom in gently, so parts are never clipped
  const kd = tgt.dist > cam.dist ? Math.max(k, 1 - Math.exp(-dt / (FR.smoothing * 0.4))) : k;
  cam.dist += (tgt.dist - cam.dist) * kd;
  cam.y += (tgt.y - cam.y) * k;
  const visibleH = 2 * cam.dist * Math.tan(THREE.MathUtils.degToRad(FR.fov) / 2);
  const ty = cam.y - FR.verticalBias * visibleH;
  camera.position.set(0, ty + Math.sin(elev) * cam.dist, Math.cos(elev) * cam.dist);
  camera.lookAt(0, ty, 0);
}

// ── show director ───────────────────────────────────────────────────────────
let showPhase = 'loading';     // loading | idle | burst | spin | tricks | explode | assembly | gap | flyin | flyout | return
let phaseT = 0, showT = 0;
let paused = false, pauseDone = false, pauseStart = 0;
let lastStrength = 0;
const burst = new Burst(scene, config, LIGHT);
const dust = new Dust(scene, config, LIGHT);
const raycaster = new THREE.Raycaster();
const plane = new THREE.Plane();
const tmp = new THREE.Vector3();
const flyStart = new THREE.Vector3();

function setPhase(p) { showPhase = p; phaseT = 0; }

// idle.showDrone: the drone is always on stage, rotating; the gesture plays the show on it.
// Otherwise the drone is hidden while idle and flies in from the burst.
const IDLE_DRONE = config.idle.showDrone !== false;
let yaw = 0, yawSpeed = 0;

function startShow(strength, origin) {
  if (showPhase !== 'idle') return false;
  gesture.setBusy(true);
  setHint(false);
  lastStrength = strength;
  showT = 0;

  // burst origin: hand position on screen projected onto the drone's plane
  const r = config.burst.originRange;
  const sx = 0.5 + (origin.x - 0.5) * r, sy = 0.5 + (origin.y - 0.5) * r;
  updateCamera(0, true);
  camera.updateMatrixWorld();
  raycaster.setFromCamera(new THREE.Vector2(sx * 2 - 1, -(sy * 2 - 1)), camera);
  camera.getWorldDirection(tmp);
  plane.setFromNormalAndCoplanarPoint(tmp.negate(), new THREE.Vector3(0, cam.y, 0));
  const hit = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(plane, hit)) hit.set(0, cam.y, 0);
  // the drone starts deep behind the burst, on the same line of sight, so it emerges from the light
  flyStart.copy(hit).addScaledVector(raycaster.ray.direction, TL.flyInDepth);
  const homeEnd = IDLE_DRONE ? TL.burstLead + TL.spinDuration * 0.55 : TL.burstLead + TL.flyInDuration * 0.62;
  burst.fire(hit, strength, new THREE.Vector3(0, 0, 0), TL.burstLead + 0.15, homeEnd, camera);

  if (!IDLE_DRONE) { hoverAction.reset().setEffectiveWeight(1).play(); explodeAction.stop(); }
  setPhase('burst');
  return true;
}

const ease = {
  outCubic: (x) => 1 - Math.pow(1 - x, 3),
  outQuint: (x) => 1 - Math.pow(1 - x, 5),
  inCubic: (x) => x * x * x,
  inOutSine: (x) => -(Math.cos(Math.PI * x) - 1) / 2,
};
const lerp = THREE.MathUtils.lerp;

// ── show sequence ──────────────────────────────────────────────────────────
//  config.timeline.sequence lists the segments played after the burst, in order:
//  'spin' | 'tricks' | 'explode' | 'assembly'. Short hover pauses separate them.
const TR = TL.tricks, AS = TL.assembly;
function sequence() {
  return (TL.sequence || ['spin', 'explode']).filter((n) =>
    (n !== 'assembly' || assemblyAction) && (n !== 'spin' || IDLE_DRONE));
}
let seq = [], seqIndex = 0, gapNext = 0;
function startSegment(i) {
  seqIndex = i;
  const name = seq[i];
  if (!name) { setPhase(IDLE_DRONE ? 'return' : 'flyout'); return; }
  setPhase(name);
  if (name === 'explode') {
    explodeAction.reset().setEffectiveTimeScale(TL.explodeTimeScale).setEffectiveWeight(1).play();
    hoverAction.crossFadeTo(explodeAction, TL.crossFade, false);
    paused = false; pauseDone = TL.explodePause <= 0;
  } else if (name === 'assembly') {
    // parts fly off the drone to the layout (cross-fade), hold, then the build plays fast
    assemblyAction.reset().setEffectiveWeight(1).setEffectiveTimeScale(0).play();
    assemblyAction.time = AS.start;
    hoverAction.crossFadeTo(assemblyAction, AS.crossFade, false);
    alignYawTarget = Math.ceil(yaw / (Math.PI * 2)) * Math.PI * 2; // turn to the front view
  }
}
function gapThen(next, seconds) { setPhase('gap'); gapNext = next; phaseGap = seconds; }
let phaseGap = 0, alignYawTarget = 0;
const popIn = (u) => { const c = 1.70158; return 1 + (c + 1) * Math.pow(u - 1, 3) + c * Math.pow(u - 1, 2); }; // ease-out-back
const ease3 = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);

// one flight trick at local time u (0..1): returns pivot offsets
function trickPose(name, u, o) {
  const s = Math.sin(u * Math.PI);
  o.x = 0; o.y = 0; o.rx = 0; o.ry = 0; o.rz = 0;
  if (name === 'flip') {            // hop up and do a front flip
    o.y = s * TR.lift;
    o.rx = Math.PI * 2 * ease3(Math.min(1, Math.max(0, (u - 0.15) / 0.7)));
  } else if (name === 'roll') {     // barrel roll with a small rise
    o.y = s * TR.lift * 0.45;
    o.rz = -Math.PI * 2 * ease3(Math.min(1, Math.max(0, (u - 0.1) / 0.8)));
  } else if (name === 'riseSpin') { // climb while spinning, then dive back with the nose down
    if (u < 0.55) { const k = u / 0.55; o.y = TR.lift * Math.sin(k * Math.PI / 2); o.ry = Math.PI * 2 * ease3(k); }
    else { const k = (u - 0.55) / 0.45; o.y = TR.lift * (1 - ease3(k)) - Math.sin(k * Math.PI) * 0.06; o.rx = Math.sin(k * Math.PI) * 0.45; }
  }
  return o;
}
const _tp = {};

function updateShow(dt) {
  phaseT += dt;
  showT += dt;
  const flyFrom = flyStart, flyTo = TL.flyOutTo;
  switch (showPhase) {
    case 'burst':
      if (phaseT >= TL.burstLead) {
        seq = sequence();
        if (IDLE_DRONE) startSegment(0);
        else { setPhase('flyin'); pivot.visible = true; pivot.position.copy(flyStart); pivot.scale.setScalar(0.35); }
      }
      break;
    case 'flyin': {
      const u = Math.min(1, phaseT / TL.flyInDuration);
      const p = ease.outQuint(u);
      pivot.position.set(lerp(flyFrom.x, 0, p), lerp(flyFrom.y, 0, ease.outCubic(u)), lerp(flyFrom.z, 0, p));
      pivot.rotation.set(0, -Math.PI * 2 * TL.flyInSpins * (1 - ease.outCubic(u)), Math.sin(u * Math.PI) * 0.28 * (1 - u));
      pivot.scale.setScalar(lerp(0.35, 1, ease.outCubic(u)));
      if (u >= 1) gapThen(0, TL.hoverAfterFlyIn);
      break;
    }
    case 'gap':
      if (phaseT >= phaseGap) startSegment(gapNext);
      break;
    case 'spin': {
      // the burst energises the drone: one fast turn with a small lift and pulse
      const u = Math.min(1, phaseT / TL.spinDuration);
      pivot.rotation.set(0, Math.PI * 2 * TL.spinTurns * ease3(u), 0);
      pivot.position.set(0, Math.sin(u * Math.PI) * TL.spinLift, 0);
      pivot.scale.setScalar(1 + Math.sin(u * Math.PI) * 0.04);
      if (u >= 1) { pivot.rotation.set(0, 0, 0); pivot.position.set(0, 0, 0); pivot.scale.setScalar(1); gapThen(seqIndex + 1, TL.hoverAfterFlyIn); }
      break;
    }
    case 'tricks': {
      let t = phaseT, done = true;
      for (const name of TR.list) {
        const d = TR.durations[name] || 1.4;
        if (t < d) { trickPose(name, t / d, _tp); done = false; break; }
        t -= d;
        if (t < TR.gap) { trickPose(name, 1, _tp); done = false; break; }
        t -= TR.gap;
      }
      if (done) { pivot.position.set(0, 0, 0); pivot.rotation.set(0, 0, 0); gapThen(seqIndex + 1, TL.segmentGap); break; }
      pivot.position.set(_tp.x, _tp.y, 0);
      pivot.rotation.set(_tp.rx, _tp.ry, _tp.rz);
      break;
    }
    case 'explode': {
      const t = explodeAction.time;
      if (!pauseDone && !paused && t >= TL.explodePauseAt * explodeDuration) {
        paused = true; explodeAction.setEffectiveTimeScale(0); pauseStart = phaseT;
      }
      if (paused && phaseT - pauseStart >= TL.explodePause) {
        paused = false; pauseDone = true; explodeAction.setEffectiveTimeScale(TL.explodeTimeScale);
      }
      const remaining = (explodeDuration - t) / Math.max(1e-3, TL.explodeTimeScale);
      if (!paused && remaining <= TL.crossFade) {
        hoverAction.reset().setEffectiveWeight(1).play();
        explodeAction.crossFadeTo(hoverAction, TL.crossFade, false);
        gapThen(seqIndex + 1, TL.crossFade + TL.segmentGap);
      }
      break;
    }
    case 'assembly': {
      if (phaseT >= AS.crossFade + AS.holdLayout && assemblyAction.getEffectiveTimeScale() === 0) {
        assemblyAction.setEffectiveTimeScale(AS.timeScale);
      }
      const remaining = (AS.end - assemblyAction.time) / AS.timeScale;
      if (assemblyAction.getEffectiveTimeScale() > 0 && remaining <= AS.crossFadeOut) {
        hoverAction.reset().setEffectiveWeight(1).play();
        assemblyAction.crossFadeTo(hoverAction, AS.crossFadeOut, false);
        gapThen(seqIndex + 1, AS.crossFadeOut + TL.hoverAfterAssemble);
      }
      break;
    }
    case 'flyout': {
      const u = Math.min(1, phaseT / TL.flyOutDuration);
      const p = ease.inCubic(u);
      pivot.position.set(lerp(0, flyTo.x, p), lerp(0, flyTo.y, p), lerp(0, flyTo.z, p));
      pivot.rotation.set(-0.25 * ease.inOutSine(u), Math.PI * 2 * TL.flyOutSpins * p, 0);
      pivot.scale.setScalar(lerp(1, 0.4, p));
      if (u >= 1) {
        pivot.visible = false;
        mixer.stopAllAction();
        setPhase('return');
      }
      break;
    }
    case 'return':
      if (phaseT >= TL.idleReturnDelay) {
        pivot.position.set(0, 0, 0); pivot.rotation.set(0, 0, 0); pivot.scale.setScalar(1);
        setPhase('idle');
        setHint(true);
        gesture.setBusy(false);
      }
      break;
  }
}

// ── interactive mode ───────────────────────────────────────────────────────
//  hands down → drone floats in the back · raised + joined → drone comes to the centre
//  hands open → explodes · hands join → parts come back together · hands down → back
const INTERACTIVE = config.mode !== 'show';
const IA = config.interactive;
const parkPos = new THREE.Vector3(IA.parkPosition.x, IA.parkPosition.y, IA.parkPosition.z);
const ia = { open: 0, openTarget: 0, yawTarget: null, manual: false, state: 'idle', t: 0, from: new THREE.Vector3(), target: 'assembled', active: false, seg: 'out', clipT: 0, bob: 0 };
let clipE = 0, clipR = 0, clipA = 0; // explode ends · reassembly starts · reassembly ends (set after measuring)

function findExplodeSegments() {
  // plateau of maximum spread = fully exploded hold; skip it so the drone reacts instantly
  const m = explodeSamples.map((b) => b.rXZ + (b.maxY - b.minY));
  const mMax = Math.max(...m), m0 = m[0];
  const plateau = explodeSamples.filter((b, i) => m[i] > mMax - 0.004 * mMax);
  clipE = IA.explodeEnd ?? plateau[0].t;
  clipR = IA.reassembleStart ?? plateau[plateau.length - 1].t;
  const after = explodeSamples.find((b, i) => b.t > clipR && Math.abs(m[i] - m0) < 0.003 * m0);
  clipA = IA.reassembleEnd ?? (after ? after.t : explodeDuration);
  console.info(`[interactive] exploded_view: explode 0→${clipE.toFixed(2)}s, reassemble ${clipR.toFixed(2)}→${clipA.toFixed(2)}s`);
  buildOpenCurve();
}

// The animation in the model keeps the parts still for its first third, then moves them fast.
// Measure how far the parts have travelled at each moment of 0→clipE, and invert it, so that
// "10% open" = parts 10% of the way out: the drone starts opening as soon as the hands do.
let openCurve = null;
function buildOpenCurve() {
  const clip = gltfData.animations.find((c) => c === explodeAction.getClip());
  const tracks = clip.tracks.filter((t) => t.name.endsWith('.position'));
  if (!tracks.length || !clipE) return;
  const N = 200, start = tracks.map((t) => Array.from(t.createInterpolant().evaluate(0)));
  const interps = tracks.map((t) => t.createInterpolant());
  const moved = [];
  for (let i = 0; i <= N; i++) {
    const tt = clipE * i / N;
    let d = 0;
    interps.forEach((ip, k) => { const v = ip.evaluate(tt), p0 = start[k]; d += Math.hypot(v[0] - p0[0], v[1] - p0[1], v[2] - p0[2]); });
    moved.push(Math.max(d, moved.length ? moved[moved.length - 1] : 0));   // never goes backwards
  }
  const full = moved[N];
  if (!(full > 0)) return;
  openCurve = { moved: moved.map((d) => d / full), N };
}
// open fraction (0..1, how far the parts should be out) → time in the animation
function openToClipTime(f) {
  if (!openCurve) return f * clipE;
  const { moved, N } = openCurve;
  if (f <= 0) return 0;
  if (f >= 1) return clipE;
  let i = 1; while (i < N && moved[i] < f) i++;
  const a = moved[i - 1], b = moved[i], u = b > a ? (f - a) / (b - a) : 0;
  // below the first movement there is only stillness: jump straight to where motion starts
  return clipE * (i - 1 + u) / N;
}

function iaSet(state) { ia.state = state; ia.t = 0; ia.from.copy(pivot.position); updateIAHint(); }
function updateIAHint() {
  const H = IA.hints;
  let text = H.idle;
  if (ia.state === 'summon' || ia.state === 'center') text = ia.target === 'exploded' ? H.exploded : H.center;
  hintTextEl.textContent = text;
  hintEl.classList.toggle('armed', ia.state !== 'idle' && ia.state !== 'leave');
  setHint(ia.state !== 'leave');
}
function setTarget(t) {
  if (ia.target === t) return;
  ia.target = t;
  if (t === 'exploded' && !ia.active) {
    // start the explosion from the assembled pose, blending out of the hover animation
    ia.active = true; ia.seg = 'out'; ia.clipT = 0;
    explodeAction.reset().setEffectiveWeight(1).play();
    explodeAction.paused = true; explodeAction.time = 0;
    hoverAction.crossFadeTo(explodeAction, IA.blend, false);
    if (IA.burstOnExplode) burstFromHands();
  }
  updateIAHint();
}
function burstFromHands() {
  const o = gesture.person?.mid || { x: 0.5, y: 0.6 };
  const origin = { x: config.camera.mirror ? 1 - o.x : o.x, y: o.y };
  const r = config.burst.originRange;
  raycaster.setFromCamera(new THREE.Vector2((0.5 + (origin.x - 0.5) * r) * 2 - 1, -((0.5 + (origin.y - 0.5) * r) * 2 - 1)), camera);
  camera.getWorldDirection(tmp);
  plane.setFromNormalAndCoplanarPoint(tmp.negate(), new THREE.Vector3(0, cam.y, 0));
  const hit = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(plane, hit)) hit.set(0, cam.y, 0);
  burst.fire(hit, 0.6, new THREE.Vector3(), 0.2, 0.7, camera);
}

// drive exploded_view by hand: 'out' = 0→clipE (exploding), 'in' = clipR→clipA (reassembling)
function updateExplode(dt) {
  if (!ia.active) return;
  const step = dt * IA.explodeSpeed;
  if (ia.target === 'exploded') {
    if (ia.seg === 'out') ia.clipT = Math.min(clipE, ia.clipT + step);
    else { ia.clipT -= step; if (ia.clipT <= clipR) { ia.seg = 'out'; ia.clipT = clipE; } } // reverse the reassembly
  } else {
    if (ia.seg === 'out') {
      if (ia.clipT >= clipE - 1e-3) { ia.seg = 'in'; ia.clipT = clipR; }   // fully exploded → natural reassembly
      else ia.clipT = Math.max(0, ia.clipT - step);                        // mid-explosion → reverse it
    } else ia.clipT = Math.min(clipA, ia.clipT + step);
    if (ia.clipT <= 0 || ia.clipT >= clipA) {
      ia.active = false;
      hoverAction.reset().setEffectiveWeight(1).play();
      explodeAction.crossFadeTo(hoverAction, IA.blend, false);
    }
  }
  explodeAction.time = ia.clipT;
}

const easeIO = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
function updateInteractive(dt) {
  ia.t += dt;
  ia.bob += dt;
  const S = gesture.sig;
  // someone seen recently (checked against the clock, so it also works if the detector stalls)
  S.presentNow = S.present && performance.now() - (S.lastSeen ?? -1e9) < IA.lostMs;
  if (ia.manual && S.presentNow) ia.manual = false;            // a real person takes over from keyboard testing
  // the drone always stays in the centre, floating gently up and down
  pivot.position.set(0, Math.sin((ia.bob / IA.bobPeriod) * Math.PI * 2) * IA.bobAmplitude, 0);
  if (!ia.manual) {
    // touch-screen style: the opening follows the gap between the hands
    //   palms joined → 0 (original), a little apart → a little open, arms wide → fully open
    if (!S.presentNow) ia.openTarget = 0;                           // nobody there → back to original
    else if (S.raising) ia.openTarget = 0;                         // turning with one raised hand: drone closed
    else if (S.afterRaise) ia.openTarget = 0;                      // hand lowered after turning: original position
    else if (S.handsLow) ia.openTarget = 0;                        // hands down at the lower body: original position
    else if (S.gap != null) ia.openTarget = THREE.MathUtils.clamp((S.gap - IA.gapClosed) / (IA.gapOpen - IA.gapClosed), 0, 1);
    else ia.openTarget = 0;   // no hands and no wrists for a moment (palms joined out of sight, or hands down) → original
  }
  updateOpen(dt);
}

// the drone's opening (0 = original, 1 = fully exploded) follows ia.openTarget closely,
// so it moves as fast as the hands do; a tiny bit of smoothing removes camera jitter
// real time since the last frame (not capped), so the drone keeps up with the hands even if frames are slow
function realDt(key) {
  const now = performance.now(), d = ia[key] ? Math.min(0.5, (now - ia[key]) / 1000) : 1 / 60;
  ia[key] = now; return d;
}
// Camera results arrive in steps (10–30 per second). Instead of jumping to each new value and
// waiting, glide toward it at a steady speed over one camera interval: smooth continuous motion
// that is only one camera frame behind the hands.
function glide(g, target, dt, follow) {
  const now = performance.now();
  if (g.target !== target) {
    if (g.target != null && g.changedAt) g.interval += (Math.min(160, Math.max(25, now - g.changedAt)) - g.interval) * 0.3;
    g.target = target; g.changedAt = now; g.from = g.value; g.t = 0;
  }
  g.t += dt;
  // glide over the real time between camera results (measured from the results themselves, so a resting
  // hand, whose value doesn't change, can't make it think the camera is slow)
  const iv = gesture && gesture.detFps > 2 ? Math.min(160, Math.max(25, 1000 / gesture.detFps)) : g.interval;
  const u = Math.min(1, g.t / (iv / 1000));
  const lin = g.from + (target - g.from) * u;
  g.value += (lin - g.value) * (1 - Math.exp(-dt / (follow ?? IA.followTime)));   // rounding of the corners
  return g.value;
}
const openGlide = { value: 0, from: 0, target: 0, t: 0, interval: 60, changedAt: 0 };
const yawGlide = { value: 0, from: 0, target: 0, t: 0, interval: 60, changedAt: 0 };
function updateOpen(dt) {
  dt = realDt('openAt');
  openGlide.value = ia.open;
  ia.open = THREE.MathUtils.clamp(glide(openGlide, ia.openTarget, dt), 0, 1);
  if (ia.open > 0.002 && !ia.active) {
    ia.active = true;
    explodeAction.reset().setEffectiveWeight(1).play();
    explodeAction.paused = true; explodeAction.time = 0;
    hoverAction.crossFadeTo(explodeAction, IA.blend, false);
  }
  if (!ia.active) return;
  explodeAction.time = openToClipTime(ia.open);
  ia.target = ia.openTarget > 0.5 || ia.open > 0.5 ? 'exploded' : 'assembled';
  if (ia.openTarget === 0 && ia.open < 0.002) {
    ia.open = 0; ia.active = false; ia.target = 'assembled';
    hoverAction.reset().setEffectiveWeight(1).play();
    explodeAction.crossFadeTo(hoverAction, IA.blend, false);
  }
}

// one full turn; the drone opens first if it is closed (turning always happens open)
function startSpin(dir) {
  const now = performance.now(), d = dir === 'left' ? -1 : 1;
  if (ia.spin || now < (ia.spinUntil || 0)) return;
  if (!ia.manual && d !== ia.lastSpinDir && now < (ia.spinUntil || 0) - IA.spinCooldownMs + IA.reverseCooldownMs) return; // hand coming back
  ia.lastSpinDir = d;
  setTarget('exploded');
  ia.spin = { from: yaw, t: 0, dir: dir === 'left' ? -1 : 1 };
  // the turn opened the drone: forget the old hand state so joining the palms again closes it
  gesture.sig.hand = null; gesture.sig.cand = null; ia.lastHand = null;
}

// keyboard / click test: steps through the interaction without a camera
function iaStep() {
  ia.manual = true;
  ia.openTarget = ia.openTarget > 0.5 ? 0 : 1;
}

// ── hint ────────────────────────────────────────────────────────────────────
function setHint(show) { hintEl.classList.toggle('show', show && config.display.showHint !== false); }
function setArmedHint(armed) {
  hintEl.classList.toggle('armed', armed);
  hintTextEl.textContent = armed ? config.idle.armedText : config.idle.hintText;
}

// ── input ───────────────────────────────────────────────────────────────────
const gesture = new GestureInput(config);
gesture.addEventListener('trigger', (e) => { if (!INTERACTIVE) startShow(e.detail.strength, e.detail.origin); });
gesture.addEventListener('armed', (e) => { if (!INTERACTIVE && showPhase === 'idle') setArmedHint(e.detail.armed); });
const debug = new DebugView(stageEl, gesture, config);

window.addEventListener('keydown', (e) => {
  if (e.code === config.keys.debug && config.display.allowDebug) debug.toggle();
  else if (e.code === 'KeyF' && config.display.allowDebug) gesture.setFastShutter(!(gesture.shutter || '').startsWith('fast'));   // test: fast / auto shutter
  else if (e.code === config.keys.test) {
    e.preventDefault();
    if (INTERACTIVE) iaStep(); else startShow(config.burst.testStrength, { x: 0.5, y: 0.62 });
  } else if (INTERACTIVE && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
    ia.manual = true; ia.yawTarget = yaw + (e.code === 'ArrowLeft' ? -1 : 1) * Math.PI / 4; // 45° per press
  } else if (INTERACTIVE && (e.code === 'Backspace' || e.code === 'Escape')) {
    ia.manual = true; ia.homeReq = true; ia.openTarget = 0;
  }
});
window.addEventListener('pointerdown', () => {
  if (config.keys.clickToTest) { if (INTERACTIVE) iaStep(); else startShow(config.burst.testStrength, { x: 0.5, y: 0.62 }); }
});
window.addEventListener('resize', resize);

// ── loop ────────────────────────────────────────────────────────────────────
const timer = new THREE.Timer();
timer.connect(document);
let fps = 60;
function frame(time) {
  timer.update(time);
  const dt = Math.min(timer.getDelta(), 1 / 20);
  if (dt > 0) fps += (1 / dt - fps) * 0.05;
  if (INTERACTIVE) { if (showPhase !== 'loading') updateInteractive(dt); }
  else if (showPhase !== 'loading' && showPhase !== 'idle') updateShow(dt);
  // turntable: continuous rotation, easing between idle speed and (slower) show speed
  if (showPhase === 'assembly') {
    // face the front so the parts layout stays off to the side while the drone is built
    yaw += (alignYawTarget - yaw) * (1 - Math.exp(-dt / 0.45));
    yawSpeed = 0;
  } else if (INTERACTIVE) {
    // touch-screen style turning: one hand raised, move it sideways → the drone turns with it,
    // as far and as fast as the hand moves. Hands joined / nobody there → face the front again.
    const S = gesture.sig, rdt = realDt('yawAt');
    if (ia.yawTarget == null) ia.yawTarget = yaw;
    if (!ia.manual && S.dragAccum) {
      ia.yawTarget += THREE.MathUtils.degToRad(IA.dragGain) * S.dragAccum; S.dragAccum = 0; ia.homeReq = false;
    }
    const joined = !S.raising && (S.afterRaise || S.handsLow || S.gap != null && S.gap <= (IA.joinGap ?? 0.35));   // palms together, or hand lowered after turning → original position
    if (ia.homeReq || (!ia.manual && (joined || !S.presentNow))) {
      ia.yawTarget = Math.round(yaw / (Math.PI * 2)) * Math.PI * 2;   // nearest "facing front"
      // glide back, finishing the last degrees at a steady minimum speed (no slow creep at the end)
      const diff = ia.yawTarget - yaw, step = Math.min(Math.max(Math.abs(diff) * (1 - Math.exp(-rdt / IA.homeTime)), THREE.MathUtils.degToRad(60) * rdt), THREE.MathUtils.degToRad(IA.maxHomeSpeed ?? 240) * rdt);
      yaw += Math.sign(diff) * Math.min(Math.abs(diff), step);
      if (Math.abs(ia.yawTarget - yaw) < 1e-3) { yaw = ia.yawTarget; ia.homeReq = false; }
    } else {
      yawGlide.value = yaw;
      const prevYaw = yaw;
      yaw = glide(yawGlide, ia.yawTarget, rdt, IA.yawFollowTime);
      // speed limit: no sudden jumps however the hand detection behaves
      const maxStep = THREE.MathUtils.degToRad(IA.maxYawSpeed ?? 360) * rdt;
      yaw = prevYaw + THREE.MathUtils.clamp(yaw - prevYaw, -maxStep, maxStep);
    }
    yawSpeed = 0;
  } else {
    const targetSpeed = THREE.MathUtils.degToRad(showPhase === 'idle' || showPhase === 'return' ? config.idle.rotationSpeed : TL.showRotationSpeed);
    yawSpeed += (targetSpeed - yawSpeed) * (1 - Math.exp(-dt / 0.8));
    yaw += yawSpeed * dt;
  }
  turntable.rotation.y = yaw;
  // undo last frame's table-part scaling first: the mixer only rewrites values that change
  for (const tb of tableBones) if (tb.saved) { tb.bone.scale.copy(tb.saved); tb.saved = null; }
  if (mixer && pivot.visible) mixer.update(dt);
  if (showPhase === 'assembly' && tableBones.length) {
    // hide parts that are still waiting on the layout table; pop them in as they start moving
    const AS_ = TL.assembly, t = assemblyAction.time;
    const fadeOut = assemblyAction.getEffectiveTimeScale() === 0 ? Math.min(1, phaseT / AS_.crossFade) : 1;
    for (const tb of tableBones) {
      const { bone, depart } = tb;
      let k;
      if (t < depart) k = 1 - THREE.MathUtils.smoothstep(fadeOut, 0.45, 1); // shrink away while flying to the table
      else k = popIn(Math.min(1, (t - depart) / (AS_.popIn * AS_.timeScale)));
      if (k < 0.9999) { tb.saved = (tb.saved || new THREE.Vector3()).copy(bone.scale); bone.scale.multiplyScalar(Math.max(1e-4, k)); }
    }
  }
  if (hoverBounds) updateCamera(dt);
  if (shadow.visible && hoverBounds) {
    // stays on an imaginary floor below the lowest exploded part; fades with height and distance
    const floorY = shadowFloorY;
    const h = Math.max(0, pivot.position.y - 0) + Math.abs(pivot.position.z) * 0.15;
    shadow.position.set(pivot.position.x, floorY, pivot.position.z);
    shadow.scale.setScalar(hoverBounds.rXZ * 1.9 * pivot.scale.x * (1 + h * 0.6));
    // only once the drone is near its spot (no stray smudge while it is far away)
    const near = Math.max(0, 1 - pivot.position.distanceTo(_origin) / 0.8);
    shadowFade += ((showPhase === 'assembly' ? 0 : 1) - shadowFade) * (1 - Math.exp(-dt / 0.4));
    shadow.material.opacity = pivot.visible ? 0.26 * near * shadowFade * Math.min(1, pivot.scale.x) : 0;
  }
  burst.update(dt, camera, viewH);
  dust.update(dt, camera, viewH);
  // light theme renders directly so the white background stays exactly white (no tone mapping/bloom on it)
  if (LIGHT) renderer.render(scene, camera); else composer.render(dt);
  debug.draw({ open: ia.open, target: ia.target, spinning: !!ia.spin, spinDir: ia.spin ? ia.spin.dir : 0, yawDeg: yaw * 57.2958, showPhase: INTERACTIVE ? `${ia.state} · ${ia.target}${ia.active ? ` (open ${(ia.open * 100).toFixed(0)}%)` : ''}` : showPhase, fps, size: `${viewW}x${viewH} @${renderer.getPixelRatio()}x` });
}

// ── boot ────────────────────────────────────────────────────────────────────
async function boot() {
  resize();
  hintTextEl.textContent = config.idle.hintText;
  if (config.display.allowDebug && new URLSearchParams(location.search).has('debug')) debug.toggle(true);
  renderer.setAnimationLoop(frame);
  gesture.start().catch((err) => console.error('[gesture] start failed', err));
  try {
    gltfData = await loadModel();
  } catch (err) {
    console.error('[model]', err);
    loaderEl.textContent = `Model failed to load: ${err.message}`;
    return;
  }
  updateCamera(0, true);
  dust.points.scale.setScalar(cam.dist / 4.5);
  // warm up shaders so the first reveal doesn't hitch
  pivot.visible = true;
  hoverAction.reset().play(); mixer.update(0);
  await renderer.compileAsync(scene, camera);
  if (LIGHT) renderer.render(scene, camera); else composer.render(0);
  if (!IDLE_DRONE) { pivot.visible = false; mixer.stopAllAction(); }
  loaderEl.classList.add('done');
  if (INTERACTIVE) {
    findExplodeSegments();
    pivot.visible = true;
    hoverAction.reset().play();
    pivot.position.set(0, 0, 0);
    setPhase('interactive');
    iaSet('center');
  } else {
    setPhase('idle');
    setHint(true);
  }
  // expose for console tinkering / automated checks
  window.app = { THREE, scene, camera, renderer, gesture, config, startShow, get phase() { return showPhase; }, pivot, mixer, cam, animations: gltfData.animations, get ia() { return ia; }, get yaw() { return yaw; }, openToClipTime, get clipE() { return clipE; } };
  // new version published? reload by itself (only while nobody is in front of the camera)
  if (config.autoUpdate !== false && config.version) {
    setInterval(async () => {
      try {
        const txt = await (await fetch('config.js', { cache: 'no-store' })).text();
        const v = (txt.match(/version:\s*'([^']*)'/) || [])[1];
        if (v && v !== config.version && !gesture.sig.presentNow) location.reload();
      } catch { /* offline: keep running */ }
    }, 60000);
  }
  // recordings are only kept on the local kiosk PC, never on a hosted site (privacy)
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (config.diagnostics?.record && isLocal) import('./recorder.js').then((mod) => mod.startRecorder(window.app, config.diagnostics));
}
boot();
