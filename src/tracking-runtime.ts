import type { HandLandmarker, HandLandmarkerOptions } from '@mediapipe/tasks-vision';

export type HandPoints = { x: number; y: number }[];
export function trackerOptions(root: string): HandLandmarkerOptions {
  return {
    baseOptions: { modelAssetPath: root + '/hand_landmarker.task', delegate: 'CPU' },
    runningMode: 'VIDEO', numHands: 2,
    minHandDetectionConfidence: 0.52, minHandPresenceConfidence: 0.52, minTrackingConfidence: 0.52,
  };
}
export async function createTracker(root: string): Promise<HandLandmarker> {
  const url = root + '/vision.mjs';
  const vision: typeof import('@mediapipe/tasks-vision') = await import(/* @vite-ignore */ url);
  const files = await vision.FilesetResolver.forVisionTasks(root + '/wasm');
  return vision.HandLandmarker.createFromOptions(files, trackerOptions(root));
}
