// A classic worker lets MediaPipe load its matching SIMD or baseline WASM script with importScripts.
let detector;
self.onmessage = async ({ data }) => {
  try {
    if (data.root) {
      const vision = await import(data.root + '/vision.mjs');
      const files = await vision.FilesetResolver.forVisionTasks(data.root + '/wasm');
      detector = await vision.HandLandmarker.createFromOptions(files, data.options);
      self.postMessage({ ready: true });
    } else if (data.frame && detector) {
      const result = detector.detectForVideo(data.frame, data.time);
      self.postMessage({ hands: result.landmarks, time: data.time });
    }
  } catch {
    self.postMessage({ failed: true });
  } finally {
    data.frame?.close();
  }
};
