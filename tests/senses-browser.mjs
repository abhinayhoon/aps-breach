// Local inference smoke test. Google publishes this photograph as MediaPipe test data.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
const sample = await fetch('https://storage.googleapis.com/mediapipe-assets/right_hands.jpg').then(r => r.arrayBuffer());
assert.equal(createHash('sha256').update(Buffer.from(sample)).digest('hex'), '4b5134daa4cb60465535239535f9f74c2842aba3aa5fd30bf04ef5678f93d87f');
const server = await createServer({
  logLevel: 'error', server: { host: '127.0.0.1', port: 0, headers: { 'Content-Security-Policy': "connect-src 'self' ws:" } },
  plugins: [{ name: 'hand-test', configureServer(vite) {
    vite.middlewares.use('/probe', (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<title>Local input test</title>'); });
    vite.middlewares.use('/hand-sample', (_req, res) => { res.setHeader('Content-Type', 'image/jpeg'); res.end(Buffer.from(sample)); });
  } }],
});
await server.listen();
const localChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || (existsSync(localChrome) ? localChrome : undefined),
    args: ['--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const outside = [];
  await page.context().route(/^https?:\/\//, route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    outside.push(route.request().url()); return route.abort();
  });
  await page.goto(origin + '/probe');
  const counts = await page.evaluate(async origin => {
    const { createTracker } = await import('/src/tracking-runtime.ts');
    const photo = new Image(); photo.src = '/hand-sample'; await photo.decode();
    const detector = await createTracker(origin + '/tracking');
    try { return detector.detectForVideo(photo, performance.now()).landmarks.map(hand => hand.length); }
    finally { detector.close(); }
  }, origin);
  assert.deepEqual(counts, [21, 21]);
  await page.evaluate(async () => {
    const { GestureInput, MotionInput, Soundscape } = await import('/src/senses.ts');
    const canvas = document.createElement('canvas'); canvas.width = 720; canvas.height = 382;
    const context = canvas.getContext('2d'), photo = new Image();
    photo.src = '/hand-sample'; await photo.decode(); context.drawImage(photo, 0, 0);
    const stream = canvas.captureStream(18);
    const refresh = setInterval(() => context.drawImage(photo, 0, 0), 50);
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => stream });
    const messages = window.probeMessages = [];
    const options = { status: m => messages.push(m), grab() {}, move() {}, release() {}, fragment() {} };
    window.gestures = new GestureInput(options);
    window.finishCamera = () => {
      window.gestures.stop(); clearInterval(refresh);
      return stream.getTracks().every(track => track.readyState === 'ended');
    };
    window.GestureInput = GestureInput; window.MotionInput = MotionInput; window.Soundscape = Soundscape; window.gestureOptions = options;
    await window.gestures.start();
  });
  await page.waitForFunction(() => window.probeMessages.some(m => m.startsWith('Calibrated.')), undefined, { timeout: 30000 });
  assert.ok(await page.evaluate(() => !!window.gestures.worker), 'Inference runs in its own worker');
  assert.ok(await page.evaluate(() => window.finishCamera()));
  const denial = await page.evaluate(async () => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => { throw new DOMException('No', 'NotAllowedError'); } });
    try { await new window.GestureInput(window.gestureOptions).start(); }
    catch (e) { return e.message; }
  });
  assert.match(denial, /blocked/);
  const motion = await page.evaluate(async () => {
    let gravity = [0, 0, 0], shakes = 0;
    const sensor = new window.MotionInput({ status() {}, gravity: (...v) => { gravity = v; }, shake: () => shakes++ });
    const p = sensor.start();
    await new Promise(r => setTimeout(r, 20));
    window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { beta: 0, gamma: 0 }));
    await p;
    window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { beta: 22, gamma: 21 }));
    window.dispatchEvent(new DeviceMotionEvent('devicemotion', { acceleration: { x: 17, y: 0, z: 0 } }));
    await new Promise(r => setTimeout(r, 85));
    window.dispatchEvent(new DeviceMotionEvent('devicemotion', { acceleration: { x: -17, y: 0, z: 0 } }));
    const state = { gravity, shakes, active: sensor.active }; sensor.stop();
    return state;
  });
  assert.ok(motion.active && motion.gravity[0] > 0 && motion.gravity[1] > 0);
  assert.equal(motion.shakes, 1);
  const unavailable = await page.evaluate(async () => {
    const sensor = new window.MotionInput({ status() {}, gravity() {}, shake() {} });
    try { await sensor.start(); } catch (error) { return [error.message, sensor.active]; }
  });
  assert.match(unavailable[0], /No sensor readings/);
  assert.equal(unavailable[1], false);
  const permission = await page.evaluate(async () => {
    DeviceOrientationEvent.requestPermission = DeviceMotionEvent.requestPermission = async () => 'denied';
    const sensor = new window.MotionInput({ status() {}, gravity() {}, shake() {} });
    try { await sensor.start(); } catch (error) { return [error.message, sensor.active]; }
  });
  assert.match(permission[0], /blocked/); assert.equal(permission[1], false);
  const audio = await page.evaluate(async () => {
    const sound = new window.Soundscape(); await sound.start();
    sound.update(0.7, 0.4, 0.6); sound.cue('transfer');
    const started = sound.active; sound.stop(); return [started, sound.active];
  });
  assert.deepEqual(audio, [true, false]);
  assert.deepEqual(outside, []);
  console.log('Passed local Hand Landmarker (two photographic hands), camera-stream calibration, release/denial, injected tilt/shake, audio lifecycle and same-origin requests.');
} finally {
  await browser?.close(); await server.close();
}
