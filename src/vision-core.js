// MediaPipe detection shared by the worker and the main-thread fallback.
// Produces compact, transferable landmark arrays for the gesture engine.
import { FilesetResolver, PoseLandmarker, HandLandmarker } from '../vendor/mediapipe/vision_bundle.mjs';

const inWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;

// tasks: which models this instance runs, ['pose', 'hand'] by default. Two instances
// (one per worker) let both models run in parallel.
export async function createDetectors(cfg, baseUrl, onStage = () => {}, tasks = ['pose', 'hand']) {
  const t0 = performance.now();
  const stage = (text) => onStage(`${text} (${((performance.now() - t0) / 1000).toFixed(1)}s)`);
  stage('loading MediaPipe runtime');
  const wasmBase = new URL(cfg.wasmPath, baseUrl).href.replace(/\/$/, '');
  const fileset = await FilesetResolver.forVisionTasks(wasmBase, inWorker);

  // In a module worker the WASM loader is an ES module: import() runs it only once,
  // but MediaPipe clears self.ModuleFactory after every task it creates. Keep our own
  // reference and restore it before creating each task.
  let factory = null;
  if (inWorker) factory = (await import(fileset.wasmLoaderPath)).default;

  const create = async (Cls, options) => {
    const want = Cls === HandLandmarker && cfg.handDelegate ? cfg.handDelegate : cfg.delegate;
    for (const delegate of want === 'GPU' ? ['GPU', 'CPU'] : ['CPU']) {
      try {
        if (factory) self.ModuleFactory = factory;
        const task = await Cls.createFromOptions(fileset, {
          ...options,
          baseOptions: { ...options.baseOptions, delegate },
        });
        return { task, delegate };
      } catch (err) {
        if (delegate === 'CPU') throw err;
        console.warn(`[vision] GPU delegate failed for ${Cls.name}, falling back to CPU`, err);
      }
    }
  };

  stage('loading pose model');
  const pose = !tasks.includes('pose') ? null : await create(PoseLandmarker, {
    baseOptions: { modelAssetPath: new URL(cfg.poseModel, baseUrl).href },
    runningMode: 'VIDEO',
    numPoses: cfg.numPoses,
    minPoseDetectionConfidence: cfg.minPoseDetectionConfidence,
    minPosePresenceConfidence: cfg.minPosePresenceConfidence,
    minTrackingConfidence: cfg.minPoseTrackingConfidence,
    outputSegmentationMasks: false,
  });
  stage('loading hand model');
  const hand = !tasks.includes('hand') ? null : await create(HandLandmarker, {
    baseOptions: { modelAssetPath: new URL(cfg.handModel, baseUrl).href },
    runningMode: 'VIDEO',
    numHands: cfg.numHands,
    minHandDetectionConfidence: cfg.minHandDetectionConfidence,
    minHandPresenceConfidence: cfg.minHandPresenceConfidence,
    minTrackingConfidence: cfg.minHandTrackingConfidence,
  });

  let lastTs = 0;

  stage('warming up');
  // Warm-up: the first GPU inference compiles shaders and can take seconds.
  // Do it now on a blank frame so the first real gesture responds instantly.
  try {
    const blank = new OffscreenCanvas(256, 256);
    blank.getContext('2d').fillRect(0, 0, 256, 256);
    lastTs = performance.now();
    pose?.task.detectForVideo(blank, lastTs);
    hand?.task.detectForVideo(blank, lastTs);
  } catch (err) {
    console.warn('[vision] warm-up failed (not fatal)', err);
  }

  stage('ready');
  return {
    delegates: { ...(pose && { pose: pose.delegate }), ...(hand && { hand: hand.delegate }) },
    /** @returns {{poses: Float32Array[], hands: Float32Array[], ms: number}} */
    detect(image, timestamp) {
      const ts = Math.max(timestamp, lastTs + 1); // must be strictly increasing
      lastTs = ts;
      const t0 = performance.now();
      const pr = pose ? pose.task.detectForVideo(image, ts) : {};
      const t1 = performance.now();
      const hr = hand ? hand.task.detectForVideo(image, ts) : {};
      const t2 = performance.now();
      const poses = (pr.landmarks || []).map((lms) => {
        const a = new Float32Array(33 * 4);
        lms.forEach((p, i) => { a[i * 4] = p.x; a[i * 4 + 1] = p.y; a[i * 4 + 2] = p.z; a[i * 4 + 3] = p.visibility ?? 1; });
        return a;
      });
      const hands = (hr.landmarks || []).map((lms) => {
        const a = new Float32Array(21 * 3);
        lms.forEach((p, i) => { a[i * 3] = p.x; a[i * 3 + 1] = p.y; a[i * 3 + 2] = p.z; });
        return a;
      });
      return { poses, hands, ms: performance.now() - t0, poseMs: t1 - t0, handMs: t2 - t1 };
    },
  };
}
