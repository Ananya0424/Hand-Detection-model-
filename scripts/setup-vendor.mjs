// Copies the runtime libraries out of node_modules into ./vendor and downloads
// the MediaPipe models into ./models. Run once with internet: `npm run setup`.
// After that the app runs fully offline.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = (...p) => path.join(root, 'node_modules', ...p);
const out = (...p) => path.join(root, ...p);

function copy(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
  console.log('copied', path.relative(root, dst));
}

// three.js core + the few addons we use
copy(nm('three/build/three.module.js'), out('vendor/three/build/three.module.js'));
copy(nm('three/build/three.core.js'), out('vendor/three/build/three.core.js'));
copy(nm('three/LICENSE'), out('vendor/three/LICENSE'));
for (const f of [
  'loaders/GLTFLoader.js',
  'utils/BufferGeometryUtils.js',
  'utils/SkeletonUtils.js',
  'environments/RoomEnvironment.js',
  'postprocessing',
  'shaders',
]) copy(nm('three/examples/jsm', f), out('vendor/three/examples/jsm', f));

// MediaPipe tasks-vision (JS + WASM)
copy(nm('@mediapipe/tasks-vision/vision_bundle.mjs'), out('vendor/mediapipe/vision_bundle.mjs'));
copy(nm('@mediapipe/tasks-vision/LICENSE'), out('vendor/mediapipe/LICENSE'));
for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm',
                 'vision_wasm_module_internal.js', 'vision_wasm_module_internal.wasm'])
  copy(nm('@mediapipe/tasks-vision/wasm', f), out('vendor/mediapipe/wasm', f));

// MediaPipe models
const base = 'https://storage.googleapis.com/mediapipe-models';
const models = {
  'hand_landmarker.task': `${base}/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task`,
  'pose_landmarker_lite.task': `${base}/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task`,
  'pose_landmarker_full.task': `${base}/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task`,
};
fs.mkdirSync(out('models'), { recursive: true });
for (const [name, url] of Object.entries(models)) {
  const dst = out('models', name);
  if (fs.existsSync(dst) && fs.statSync(dst).size > 0) { console.log('have', name); continue; }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  fs.writeFileSync(dst, Buffer.from(await res.arrayBuffer()));
  console.log('downloaded', name, (fs.statSync(dst).size / 1e6).toFixed(1), 'MB');
}
