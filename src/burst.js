// GPU particle light burst + shockwave + ambient dust.
// All motion is computed in the vertex shader from per-particle launch data,
// so a burst costs one partial buffer upload and nothing per frame.
import * as THREE from 'three';

const POOL = 6000;

const particleVS = /* glsl */`
  attribute vec3 aStart;
  attribute vec3 aVel;
  attribute vec4 aTime;      // x: birth, y: life, z: homing start (0 = no homing), w: homing end
  attribute float aSize;
  attribute vec3 aColor;
  uniform float uTime;
  uniform float uDrag;
  uniform float uScale;
  uniform vec3 uTarget;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float age = uTime - aTime.x;
    float life = aTime.y;
    if (age < 0.0 || age > life) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      vAlpha = 0.0;
      return;
    }
    float k = (1.0 - exp(-uDrag * age)) / uDrag;
    vec3 p = aStart + aVel * k + vec3(0.0, -0.08, 0.0) * age * age;
    float fade = pow(1.0 - age / life, 1.4) * smoothstep(0.0, 0.04, age);
    float size = aSize;
    if (aTime.z > 0.0) {
      // homing particles: stream into the drone as it arrives
      float h = smoothstep(aTime.z, aTime.w, age);
      float swirl = (1.0 - h) * 0.25;
      vec3 tgt = uTarget + vec3(sin(age * 9.0 + aStart.x * 40.0), cos(age * 7.0 + aStart.y * 40.0), 0.0) * swirl;
      p = mix(p, tgt, h * h);
      fade = max(fade, 0.0) * (1.0 - smoothstep(0.85, 1.0, age / life));
      size *= 1.0 + h * 0.6;
    }
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = size * uScale / -mv.z;
    vColor = aColor;
    vAlpha = fade;
  }
`;

const particleFS = /* glsl */`
  uniform float uIntensity;
  uniform float uLight;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float r = length(c) * 2.0;
    float core = exp(-r * r * 9.0);
    float halo = exp(-r * r * 2.5) * 0.35;
    float a = (core + halo) * vAlpha;
    if (a < 0.003) discard;
    if (uLight > 0.5) gl_FragColor = vec4(vColor, min(1.0, a * 1.3));   // coloured sparks on white
    else gl_FragColor = vec4(vColor * uIntensity * a, a);              // emitted light on black
  }
`;

const ringVS = /* glsl */`
  varying vec2 vUv;
  void main() { vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const ringFS = /* glsl */`
  uniform float uAge;
  uniform float uStrength;
  uniform vec3 uColor;
  uniform float uLight;
  varying vec2 vUv;
  void main() {
    float r = length(vUv);
    float t = clamp(uAge / 0.9, 0.0, 1.0);
    float radius = 1.0 - pow(1.0 - t, 3.0);
    float width = mix(0.05, 0.16, t);
    float ring = exp(-pow((r - radius * 0.95) / width, 2.0)) * (1.0 - t);
    float flash = exp(-r * r * 18.0) * exp(-uAge * 7.0) * 2.5;
    float a = (ring * 0.9 + flash) * uStrength;
    if (a < 0.002) discard;
    if (uLight > 0.5) gl_FragColor = vec4(uColor, min(1.0, pow(ring, 2.0) * 0.45 * uStrength));
    else gl_FragColor = vec4(uColor * a * 2.2, a);
  }
`;

const dustVS = /* glsl */`
  attribute vec4 aSeed;
  uniform float uTime;
  uniform float uScale;
  varying float vAlpha;
  void main() {
    vec3 p = position;
    p.x += sin(uTime * 0.07 * (0.5 + aSeed.x) + aSeed.y * 6.28) * 0.25;
    p.y += mod(uTime * 0.03 * (0.3 + aSeed.z) + aSeed.w * 10.0, 10.0) - 5.0;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = (0.006 + aSeed.x * 0.01) * uScale / -mv.z;
    float tw = 0.55 + 0.45 * sin(uTime * (0.6 + aSeed.z * 1.5) + aSeed.y * 30.0);
    vAlpha = tw * smoothstep(5.0, 3.5, abs(p.y));
  }
`;
const dustFS = /* glsl */`
  uniform float uOpacity;
  uniform float uLight;
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float a = exp(-dot(c, c) * 20.0) * vAlpha * uOpacity;
    if (a < 0.003) discard;
    if (uLight > 0.5) gl_FragColor = vec4(vec3(0.45, 0.55, 0.7), a * 0.6);
    else gl_FragColor = vec4(vec3(0.75, 0.85, 1.0) * a, a);
  }
`;

export class Burst {
  constructor(scene, config, light = false) {
    this.cfg = config.burst;
    this.light = light;
    const blending = light ? THREE.NormalBlending : THREE.AdditiveBlending;
    this.time = 0;
    this.cursor = 0;

    const geo = new THREE.BufferGeometry();
    const mk = (n) => new THREE.BufferAttribute(new Float32Array(POOL * n), n).setUsage(THREE.DynamicDrawUsage);
    this.attr = { aStart: mk(3), aVel: mk(3), aTime: mk(4), aSize: mk(1), aColor: mk(3) };
    // park every particle as "dead"
    for (let i = 0; i < POOL; i++) this.attr.aTime.array[i * 4] = -1e6;
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(POOL * 3), 3));
    for (const [k, a] of Object.entries(this.attr)) geo.setAttribute(k, a);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);

    this.uniforms = {
      uTime: { value: 0 }, uDrag: { value: 1.7 }, uScale: { value: 1000 },
      uTarget: { value: new THREE.Vector3() }, uIntensity: { value: this.cfg.intensity }, uLight: { value: light ? 1 : 0 },
    };
    this.points = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: particleVS, fragmentShader: particleFS,
      transparent: true, depthWrite: false, blending,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
    scene.add(this.points);

    // shockwave + flash quad (billboarded toward the camera each frame)
    this.ringU = { uAge: { value: 99 }, uStrength: { value: 0 }, uColor: { value: new THREE.Color(light ? '#2a7bff' : '#bfe9ff') }, uLight: { value: light ? 1 : 0 } };
    this.ring = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      uniforms: this.ringU, vertexShader: ringVS, fragmentShader: ringFS,
      transparent: true, depthWrite: false, depthTest: false, blending,
    }));
    this.ring.renderOrder = 11;
    this.ring.visible = false;
    scene.add(this.ring);

    // flash light at the burst origin, and a "materialise" light at the drone
    this.flash = new THREE.PointLight('#cfefff', 0, 0, 2);
    this.arrive = new THREE.PointLight('#bfe4ff', 0, 0, 2);
    scene.add(this.flash, this.arrive);
    this.flashT = 99;

    this.colors = (light ? this.cfg.lightColors : this.cfg.colors).map((c) => new THREE.Color(c));
  }

  /**
   * @param {THREE.Vector3} origin  world position of the burst
   * @param {number} strength       0..1
   * @param {THREE.Vector3} target  where homing particles converge
   * @param {number} homeStart      seconds after the burst when homing begins
   * @param {number} homeEnd        seconds after the burst when homing particles arrive
   * @param {THREE.Camera} camera
   */
  fire(origin, strength, target, homeStart, homeEnd, camera) {
    const c = this.cfg;
    const s = 0.25 + 0.75 * strength;              // never a dud: weakest burst is still visible
    const count = Math.round(c.minParticles + (c.maxParticles - c.minParticles) * strength);
    const lightScale = this.light ? 0.55 : 1;   // on white, fewer & finer sparks read cleaner
    const speed = c.minSpeed + (c.maxSpeed - c.minSpeed) * strength;
    const t0 = this.time;
    this.uniforms.uTarget.value.copy(target);
    const A = this.attr;
    const camRight = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const camUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const camFwd = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 2);
    const dir = new THREE.Vector3();
    const start = this.cursor;

    const total = Math.round(count * lightScale);
    for (let n = 0; n < total; n++) {
      const i = (start + n) % POOL;
      // direction mostly in the screen plane so the burst reads well
      const th = Math.random() * Math.PI * 2;
      const z = (Math.random() * 2 - 1) * 0.45;
      const rr = Math.sqrt(1 - z * z);
      dir.set(0, 0, 0)
        .addScaledVector(camRight, Math.cos(th) * rr)
        .addScaledVector(camUp, Math.sin(th) * rr)
        .addScaledVector(camFwd, z);
      const v = speed * (0.08 + 0.92 * Math.pow(Math.random(), 0.8)); // wide spread: no hollow ring
      const homing = Math.random() < c.homingFraction;
      A.aStart.setXYZ(i, origin.x + (Math.random() - 0.5) * 0.04, origin.y + (Math.random() - 0.5) * 0.04, origin.z);
      A.aVel.setXYZ(i, dir.x * v, dir.y * v, dir.z * v);
      const life = homing ? homeEnd + 0.25 : c.life[0] + Math.random() * (c.life[1] - c.life[0]) * (0.6 + 0.4 * strength);
      const hs = homing ? homeStart * (0.7 + Math.random() * 0.5) : 0;
      A.aTime.setXYZW(i, t0 + Math.random() * 0.06, life, hs, homing ? homeEnd * (0.85 + Math.random() * 0.15) : 0);
      A.aSize.setX(i, (c.size[0] + Math.random() * (c.size[1] - c.size[0])) * (Math.random() < 0.06 ? 2.2 : 1) * (this.light ? 0.8 : 1));
      const col = this.colors[(Math.random() * this.colors.length) | 0];
      A.aColor.setXYZ(i, col.r, col.g, col.b);
    }
    this.cursor = (start + total) % POOL;
    for (const a of Object.values(A)) {
      a.clearUpdateRanges();
      const sz = a.itemSize;
      if (start + total <= POOL) a.addUpdateRange(start * sz, total * sz);
      else { a.addUpdateRange(start * sz, (POOL - start) * sz); a.addUpdateRange(0, (start + total - POOL) * sz); }
      a.needsUpdate = true;
    }

    if (c.shockwave) {
      this.ring.position.copy(origin);
      this.ring.scale.setScalar(0.45 + 0.75 * strength);
      this.ringU.uAge.value = 0;
      this.ringU.uStrength.value = s;
      this.ring.visible = true;
    }
    this.flash.position.copy(origin).addScaledVector(camFwd, 0.3);
    this.flashPeak = c.flash * s;
    this.flashT = 0;
    this.arrive.position.copy(target);
    this.arrivePeak = c.flash * 0.5 * s;
    this.arriveT = -homeEnd;
  }

  update(dt, camera, viewportHeight) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this.uniforms.uScale.value = viewportHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    if (this.ring.visible) {
      this.ringU.uAge.value += dt;
      this.ring.quaternion.copy(camera.quaternion);
      if (this.ringU.uAge.value > 1.2) this.ring.visible = false;
    }
    this.flashT += dt;
    this.flash.intensity = this.flashPeak ? this.flashPeak * Math.exp(-this.flashT * 4.5) : 0;
    this.arriveT += dt;
    this.arrive.intensity = this.arrivePeak && this.arriveT > -0.3 ? this.arrivePeak * Math.exp(-Math.abs(this.arriveT) * 5) : 0;
  }
}

export class Dust {
  constructor(scene, config, light = false) {
    const n = config.idle.dustCount;
    const pos = new Float32Array(n * 3), seed = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 4.5;
      pos[i * 3 + 1] = 0;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 4 - 0.5;
      for (let k = 0; k < 4; k++) seed[i * 4 + k] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    this.uniforms = { uTime: { value: 0 }, uScale: { value: 1000 }, uOpacity: { value: config.idle.dustOpacity }, uLight: { value: light ? 1 : 0 } };
    this.points = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: dustVS, fragmentShader: dustFS,
      transparent: true, depthWrite: false, blending: light ? THREE.NormalBlending : THREE.AdditiveBlending,
    }));
    this.points.frustumCulled = false;
    scene.add(this.points);
  }
  update(dt, camera, viewportHeight) {
    this.uniforms.uTime.value += dt;
    this.uniforms.uScale.value = viewportHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
  }
}
