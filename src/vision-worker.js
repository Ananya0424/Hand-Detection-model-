// Module worker: runs MediaPipe Pose + Hand landmarkers off the render thread.
import { createDetectors } from './vision-core.js';

let detectors = null;

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'init') {
    try {
      detectors = await createDetectors(msg.config, msg.baseUrl, (text) => self.postMessage({ type: 'stage', text }), msg.tasks);
      self.postMessage({ type: 'ready', delegates: detectors.delegates });
    } catch (err) {
      self.postMessage({ type: 'error', message: String(err?.message || err) });
    }
  } else if (msg.type === 'frame') {
    const { bitmap, timestamp, w, h } = msg;
    try {
      const r = detectors.detect(bitmap, timestamp);
      const transfer = [...r.poses.map((a) => a.buffer), ...r.hands.map((a) => a.buffer)];
      self.postMessage({ type: 'result', timestamp, w, h, ...r }, transfer);
    } catch (err) {
      self.postMessage({ type: 'frameError', message: String(err?.message || err) });
    } finally {
      bitmap.close();
    }
  }
};
