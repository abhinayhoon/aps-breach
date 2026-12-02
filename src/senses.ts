import type { HandPoints, createTracker } from './tracking-runtime';

type Status = (message: string) => void;
type GestureOptions = {
  cameraEnabled?(): void;
  status: Status;
  grab: (x: number, y: number) => void;
  move: (x: number, y: number, stretch: number) => void;
  release: (vx: number, vy: number) => void;
  fragment: () => void;
  hover?: (x: number, y: number) => void;
  flick?: (vx: number, vy: number) => void;
  stopped?: () => void;
};
type Point = { x: number; y: number };
const clamp = (value: number, limit = 1) => Math.max(-limit, Math.min(limit, value));
const smooth = (dt: number, rate: number) => 1 - Math.exp(-dt * rate);
const distance = (a: Point, b: Point, aspect = 1) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);

function measure(points: HandPoints, aspect: number) {
  const span = Math.max(distance(points[5], points[17], aspect), distance(points[0], points[9], aspect), 0.035);
  const radius = (a: number, b: number) => distance(points[a], points[b], aspect) / span;
  const fingers = [8, 12, 16, 20];
  const open = fingers.filter(tip => radius(tip, 0) > radius(tip - 2, 0) + 0.14).length >= 3;
  const fist = fingers.every(tip => radius(tip, 0) < radius(tip - 2, 0) + 0.08);
  const pinch = radius(4, 8);
  // Palm center (wrist + middle MCP) stays stable even as fingers snap open during release
  const palmX = 1 - points[0].x - points[9].x;
  const palmY = points[0].y + points[9].y - 1;
  return {
    x: 1 - points[8].x - points[4].x, y: points[8].y + points[4].y - 1,
    palmX, palmY,
    wrist: points[0], pinch, open: open && pinch > 0.42, fist,
  };
}

export class HandInterpreter {
  private options: GestureOptions;
  private lastTime = 0;
  private lastSeen = -Infinity;
  private lastWrist?: Point;
  private openSince?: number;
  private ready = false;
  private grabbing = false;
  private pinchSince?: number;
  private releaseSince?: number;
  private fistsSince?: number;
  private fistsLatched = false;
  private stretchStart?: number;
  private otherSince?: number;
  private stretch = 0;
  private center: Point = { x: 0, y: 0 };
  private x = 0;
  private y = 0;
  private vx = 0;
  private vy = 0;
  private lastTarget?: Point;
  private lastPalm?: Point;
  private palmVx = 0;
  private palmVy = 0;
  private velocityWindow: { vx: number; vy: number; t: number }[] = [];
  private flickFrames = 0;
  private lastFlick = -Infinity;
  constructor(options: GestureOptions) { this.options = options; }

  cancel() {
    if (this.grabbing) this.options.release(0, 0);
    this.grabbing = false;
    this.pinchSince = this.releaseSince = this.openSince = this.otherSince = this.stretchStart = undefined;
    this.fistsSince = undefined;
    this.fistsLatched = false;
    this.lastWrist = this.lastTarget = this.lastPalm = undefined;
    this.velocityWindow = [];
    this.vx = this.vy = this.palmVx = this.palmVy = this.stretch = 0;
    this.flickFrames = 0;
  }

  private pushVelocity(vx: number, vy: number, time: number) {
    this.velocityWindow.push({ vx, vy, t: time });
    while (this.velocityWindow.length && time - this.velocityWindow[0].t > 180) {
      this.velocityWindow.shift();
    }
  }

  private releaseVelocity(time: number): Point {
    let bestMag = Math.hypot(this.vx, this.vy);
    let bestX = this.vx;
    let bestY = this.vy;
    for (const s of this.velocityWindow) {
      if (time - s.t > 180) continue;
      const mag = Math.hypot(s.vx, s.vy);
      if (mag > bestMag) { bestMag = mag; bestX = s.vx; bestY = s.vy; }
    }
    return { x: clamp(bestX, 3), y: clamp(bestY, 3) };
  }

  sample(points: HandPoints[], time: number, aspect = 1) {
    const dt = Math.max(0.008, Math.min(0.12, (time - this.lastTime) / 1000));
    this.lastTime = time;
    const hands = points.filter(h => h.length === 21 && h.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)))
      .map(h => measure(h, aspect));
    if (!hands.length) {
      this.fistsSince = this.pinchSince = this.openSince = this.releaseSince = this.otherSince = undefined;
      this.flickFrames = 0;
      this.lastTarget = this.lastPalm = undefined;
      if (time - this.lastSeen > 240 && this.lastWrist) this.cancel();
      return;
    }
    const oldWrist = this.lastWrist;
    if (oldWrist) hands.sort((a, b) => distance(a.wrist, oldWrist) - distance(b.wrist, oldWrist));
    const [hand, other] = hands;
    if (oldWrist && this.grabbing && distance(hand.wrist, oldWrist) > 0.36) this.cancel();
    this.lastWrist = hand.wrist;
    this.lastSeen = time;
    if (!this.ready) {
      this.openSince = hand.open ? this.openSince ?? time : undefined;
      if (this.openSince !== undefined && time - this.openSince >= 140) {
        this.center = { x: hand.x, y: hand.y };
        this.lastTarget = { x: 0, y: 0 };
        this.lastPalm = { x: hand.palmX, y: hand.palmY };
        this.ready = true;
        this.options.status('Calibrated. Pinch to grab · Move · Flick & release to send.');
      }
      return;
    }
    if (hand.fist && other?.fist) {
      this.fistsSince ??= time;
      if (time - this.fistsSince >= 650 && !this.fistsLatched) {
        if (this.grabbing) this.options.release(0, 0);
        this.grabbing = false;
        this.fistsLatched = true;
        this.options.fragment();
      }
      this.pinchSince = undefined;
      this.flickFrames = 0;
      return;
    }
    this.fistsSince = undefined;
    this.fistsLatched = false;

    const targetX = clamp((hand.x - this.center.x) * 1.72);
    const targetY = clamp((hand.y - this.center.y) * 1.65);
    const blend = smooth(dt, 14);
    if (this.lastTarget) {
      this.palmVx += ((targetX - this.lastTarget.x) / dt - this.palmVx) * blend;
      this.palmVy += ((targetY - this.lastTarget.y) / dt - this.palmVy) * blend;
    }
    this.lastTarget = { x: targetX, y: targetY };

    // Track wrist/palm velocity cleanly even while fingers open to release
    const palmScaleX = this.lastPalm ? (hand.palmX - this.lastPalm.x) * 1.72 / dt : 0;
    const palmScaleY = this.lastPalm ? (hand.palmY - this.lastPalm.y) * 1.65 / dt : 0;
    this.lastPalm = { x: hand.palmX, y: hand.palmY };
    if (this.grabbing) {
      this.pushVelocity(clamp(palmScaleX, 3.5), clamp(palmScaleY, 3.5), time);
    }

    if (!this.grabbing) {
      if (hand.open) {
        this.options.hover?.(targetX, targetY);
        const speed = Math.hypot(this.palmVx, this.palmVy);
        if (speed > 2.0) {
          if (++this.flickFrames >= 2 && time - this.lastFlick > 850) {
            this.lastFlick = time;
            this.flickFrames = 0;
            this.pinchSince = undefined;
            this.options.flick?.(clamp(this.palmVx, 3), clamp(this.palmVy, 3));
            return;
          }
        } else {
          this.flickFrames = 0;
        }
      } else {
        this.flickFrames = 0;
      }
      this.pinchSince = hand.pinch < 0.35 ? this.pinchSince ?? time : undefined;
      if (this.pinchSince === undefined || time - this.pinchSince < 65) return;
      this.grabbing = true;
      this.flickFrames = 0;
      this.velocityWindow = [];
      this.releaseSince = this.stretchStart = this.otherSince = undefined;
      this.x = targetX; this.y = targetY;
      this.vx = this.vy = this.stretch = 0;
      this.options.grab(this.x, this.y);
    }
    if (hand.pinch > 0.50) {
      this.releaseSince ??= time;
      if (time - this.releaseSince >= 55) {
        this.grabbing = false;
        this.pinchSince = this.releaseSince = undefined;
        this.lastFlick = time;
        const v = this.releaseVelocity(time);
        this.velocityWindow = [];
        this.options.release(v.x, v.y);
      }
      return;
    }
    this.releaseSince = undefined;
    const dx = (targetX - this.x) * smooth(dt, 16);
    const dy = (targetY - this.y) * smooth(dt, 16);
    this.x += dx; this.y += dy;
    this.vx += (dx / dt - this.vx) * smooth(dt, 12);
    this.vy += (dy / dt - this.vy) * smooth(dt, 12);
    this.pushVelocity(this.vx, this.vy, time);
    let stretch = 0;
    if (other && other.pinch < 0.36) {
      this.otherSince ??= time;
      const separation = distance(hand.wrist, other.wrist, aspect);
      if (time - this.otherSince >= 90) {
        this.stretchStart ??= separation;
        stretch = Math.max(0, Math.min(1, (separation - this.stretchStart) * 2.8));
      }
    } else {
      this.stretchStart = this.otherSince = undefined;
    }
    this.stretch += (stretch - this.stretch) * smooth(dt, 12);
    this.options.move(this.x, this.y, this.stretch);
  }
}

type Result = { ready?: boolean; failed?: boolean; hands?: HandPoints[]; time: number };
const cancelled = () => new DOMException('Activation cancelled.', 'AbortError');
function cameraError(error: unknown) {
  switch ((error as { name?: string })?.name) {
    case 'NotAllowedError': case 'SecurityError': return new Error('Camera access is blocked. Allow camera access in browser settings, or use touch.');
    case 'NotFoundError': return new Error('No camera was found. Use the touch or pointer controls.');
    case 'NotReadableError': return new Error('The camera is busy. Close other camera apps and try again.');
    default: return new Error('Hand tracking could not start. Try again, or use touch and pointer controls.');
  }
}

export class GestureInput {
  active = false;
  private options: GestureOptions;
  private session?: AbortController;
  private stream?: MediaStream;
  private video?: HTMLVideoElement;
  private worker?: Worker;
  private detector?: Awaited<ReturnType<typeof createTracker>>;
  private hands?: HandInterpreter;
  private frame = 0;
  private busy = false;
  private sampleTime = -Infinity;
  private videoTime = -1;
  constructor(options: GestureOptions) { this.options = options; }

  async start() {
    if (this.session) return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Camera control needs HTTPS or localhost. You can still use touch.');
    }
    const session = this.session = new AbortController();
    try {
      this.options.status('Allow camera access to start hand tracking.');
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } }, audio: false,
      });
      if (session.signal.aborted) { stream.getTracks().forEach(track => track.stop()); throw cancelled(); }
      this.stream = stream;
      const video = this.video = document.createElement('video');
      video.muted = true; video.autoplay = true; video.playsInline = true;
      video.setAttribute('aria-hidden', 'true');
      video.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
      document.body.append(video);
      video.srcObject = stream;
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        this.stop(); this.options.status('Camera disconnected. Pointer controls are ready.');
      }, { signal: session.signal });
      await video.play();
      session.signal.throwIfAborted();
      this.options.cameraEnabled?.();
      this.options.status('Loading the local hand tracker…');
      const root = new URL('tracking', new URL(import.meta.env.BASE_URL, location.origin)).href;
      let workerReady = false;
      if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function') {
        try {
          await this.startWorker(root, session.signal);
          workerReady = true;
        } catch {
          session.signal.throwIfAborted();
          this.worker?.terminate(); this.worker = undefined;
        }
      }
      if (!workerReady) {
        const { createTracker } = await import('./tracking-runtime');
        const detector = await createTracker(root);
        if (session.signal.aborted) { detector.close(); throw cancelled(); }
        this.detector = detector;
      }
      session.signal.throwIfAborted();
      this.hands = new HandInterpreter(this.options);
      this.active = true;
      this.options.status('Hold an open palm still to calibrate.');
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) this.hands?.cancel();
      }, { signal: session.signal });
      this.frame = requestAnimationFrame(this.tick);
    } catch (error) {
      if (this.session === session) this.stop();
      if (session.signal.aborted && (error as Error)?.name === 'AbortError') throw cancelled();
      throw cameraError(error);
    }
  }

  private async startWorker(root: string, signal: AbortSignal) {
    const { trackerOptions } = await import('./tracking-runtime');
    signal.throwIfAborted();
    const worker = this.worker = new Worker(root + '/hand-worker.js', { name: 'breach-hand-tracking' });
    return new Promise<void>((resolve, reject) => {
      const finished = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); };
      const abort = () => { finished(); reject(cancelled()); };
      const timer = window.setTimeout(() => { finished(); reject(new Error('Tracker initialization timed out.')); }, 25000);
      signal.addEventListener('abort', abort, { once: true });
      const fail = () => {
        finished();
        if (this.active) this.trackingError();
        else reject(new Error('Worker tracking unavailable.'));
      };
      worker.onerror = fail;
      worker.onmessage = ({ data }: MessageEvent<Result>) => {
        if (data.ready) { finished(); resolve(); return; }
        if (data.failed) { fail(); return; }
        if (data.hands && this.video) {
          this.busy = false;
          if (!document.hidden) this.hands?.sample(data.hands, data.time, this.video.videoWidth / this.video.videoHeight);
        }
      };
      worker.postMessage({ root, options: trackerOptions(root) });
    });
  }

  private trackingError() {
    this.stop();
    this.options.status('Hand tracking stopped. Try enabling it again, or use touch.');
  }

  private tick = (time: number) => {
    const video = this.video;
    if (!this.active || !video) return;
    this.frame = requestAnimationFrame(this.tick);
    if (document.hidden || this.busy || video.readyState < 2 || video.currentTime === this.videoTime || time - this.sampleTime < (this.worker ? 48 : 76)) return;
    this.videoTime = video.currentTime; this.sampleTime = time;
    if (this.worker) {
      this.busy = true;
      const worker = this.worker;
      createImageBitmap(video).then(frame => {
        if (worker !== this.worker) { frame.close(); return; }
        worker.postMessage({ frame, time }, [frame]);
      }).catch(() => { if (worker === this.worker) this.trackingError(); });
    } else if (this.detector) {
      try {
        const result = this.detector.detectForVideo(video, time);
        this.hands?.sample(result.landmarks, time, video.videoWidth / video.videoHeight);
      } catch { this.trackingError(); }
    }
  };

  stop() {
    const running = !!this.session;
    this.session?.abort(); this.session = undefined;
    this.active = false; this.busy = false;
    this.videoTime = this.sampleTime = -1;
    cancelAnimationFrame(this.frame);
    this.worker?.terminate(); this.worker = undefined;
    this.detector?.close(); this.detector = undefined;
    this.stream?.getTracks().forEach(track => track.stop()); this.stream = undefined;
    if (this.video) { this.video.pause(); this.video.srcObject = null; this.video.remove(); this.video = undefined; }
    this.hands?.cancel(); this.hands = undefined;
    if (running) this.options.stopped?.();
  }
}

type MotionOptions = {
  status: Status; gravity: (gx: number, gy: number, spin: number) => void;
  shake: () => void; stopped?: () => void;
};
type PermissionAPI = { requestPermission?: () => Promise<string> } | undefined;
function readPermission(sensor: PermissionAPI): Promise<boolean> {
  if (!sensor) return Promise.resolve(false);
  try { return sensor.requestPermission ? sensor.requestPermission().then(value => value === 'granted', () => false) : Promise.resolve(true); }
  catch { return Promise.resolve(false); }
}

export class MotionInput {
  active = false;
  private options: MotionOptions;
  private session?: AbortController;
  private baseline?: Point;
  private screenAngle = 0;
  private gx = 0;
  private gy = 0;
  private spin = 0;
  private lastTilt = -Infinity;
  private lastUpdate = 0;
  private peak?: { x: number; y: number; z: number; time: number };
  private lastShake = -Infinity;
  private smoothedAccel?: { x: number; y: number; z: number };
  constructor(options: MotionOptions) { this.options = options; }

  async start() {
    if (this.session) return;
    if (!window.isSecureContext) throw new Error('Motion control needs HTTPS. Touch controls are ready.');
    if (!('DeviceOrientationEvent' in window || 'DeviceMotionEvent' in window)) throw new Error('This browser has no motion sensor. Drag the sculpture instead.');
    const session = this.session = new AbortController();
    const signal = session.signal;
    try {
      // Both requests are made during the activating click on iOS.
      const [orientation, movement] = await Promise.all([
        readPermission(window.DeviceOrientationEvent as PermissionAPI),
        readPermission(window.DeviceMotionEvent as PermissionAPI),
      ]);
      signal.throwIfAborted();
      if (!orientation && !movement) throw new Error('Motion access is blocked. Allow motion in browser settings, or use touch.');
      this.options.status('Hold your phone still to set neutral gravity.');
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('No sensor readings received. Use touch or try a phone with motion access.')), 3500);
        signal.addEventListener('abort', () => { clearTimeout(timer); reject(cancelled()); }, { once: true });
        const ready = () => {
          if (!this.active) { this.active = true; clearTimeout(timer); resolve(); }
        };
        if (orientation) window.addEventListener('deviceorientation', event => {
          if (event.beta == null || event.gamma == null || !Number.isFinite(event.beta + event.gamma)) return;
          this.lastTilt = performance.now();
          const beta = event.beta * Math.PI / 180;
          const gamma = event.gamma * Math.PI / 180;
          this.gravity(Math.sin(gamma) * Math.cos(beta), Math.sin(beta));
          ready();
        }, { signal });
        if (movement) window.addEventListener('devicemotion', event => {
          const now = performance.now();
          const rate = event.rotationRate;
          if (rate?.alpha != null) this.spin += (clamp(rate.alpha / 125) - this.spin) * 0.23;
          const total = event.accelerationIncludingGravity;
          if (total?.x != null && total.y != null && total.z != null && Number.isFinite(total.x + total.y + total.z)) {
            if (now - this.lastTilt > 750) this.gravity(-total.x / 9.81, total.y / 9.81);
            ready();
          }
          const net = event.acceleration;
          if (net?.x != null && net.y != null && net.z != null) {
            this.detectShake(net.x, net.y, net.z, now);
          } else if (total?.x != null && total.y != null && total.z != null) {
            const base = this.smoothedAccel ??= { x: total.x, y: total.y, z: total.z };
            base.x += (total.x - base.x) * 0.08;
            base.y += (total.y - base.y) * 0.08;
            base.z += (total.z - base.z) * 0.08;
            this.detectShake(total.x - base.x, total.y - base.y, total.z - base.z, now);
          }
        }, { signal });
      });
      signal.throwIfAborted();
      this.options.status('Motion active. Tilt to change gravity.');
    } catch (error) {
      if (this.session === session) this.stop();
      throw error;
    }
  }

  private gravity(x: number, y: number) {
    const angle = screen.orientation?.angle ?? (window as Window & { orientation?: number }).orientation ?? 0;
    if (angle !== this.screenAngle) { this.baseline = undefined; this.screenAngle = angle; }
    this.baseline ??= { x, y };
    const dx = x - this.baseline.x, dy = y - this.baseline.y;
    const a = angle * Math.PI / 180;
    const now = performance.now(), dt = Math.min(0.12, Math.max(0.005, (now - this.lastUpdate) / 1000));
    this.lastUpdate = now;
    const blend = smooth(dt, 9);
    this.gx += (clamp((dx * Math.cos(a) + dy * Math.sin(a)) * 1.8) - this.gx) * blend;
    this.gy += (clamp((dy * Math.cos(a) - dx * Math.sin(a)) * 1.8) - this.gy) * blend;
    this.options.gravity(this.gx, this.gy, this.spin);
  }

  private detectShake(x: number, y: number, z: number, time: number) {
    const magnitude = Math.hypot(x, y, z);
    if (magnitude < 14 || !Number.isFinite(magnitude) || time - this.lastShake < 1600) return;
    const peak = this.peak;
    if (peak) {
      const age = time - peak.time;
      const reversed = x * peak.x + y * peak.y + z * peak.z < -0.4 * magnitude;
      if (age > 45 && age < 400 && reversed) {
        this.lastShake = time; this.peak = undefined; this.options.shake(); return;
      }
      if (age <= 400) return;
    }
    this.peak = { x: x / magnitude, y: y / magnitude, z: z / magnitude, time };
  }

  stop() {
    const running = !!this.session;
    this.session?.abort(); this.session = undefined;
    this.active = false;
    this.baseline = this.smoothedAccel = this.peak = undefined;
    this.spin = this.gx = this.gy = this.lastUpdate = 0;
    this.lastTilt = this.lastShake = -Infinity;
    if (running) { this.options.gravity(0, 0, 0); this.options.stopped?.(); }
  }
}

type SoundCue = 'grab' | 'release' | 'fragment' | 'transfer' | 'arrive' | 'ascend';
const intervals: Record<SoundCue, [number, number, number]> = {
  grab: [112, 79, 0.31], release: [143, 224, 0.46], fragment: [403, 116, 0.88],
  transfer: [98, 462, 0.78], arrive: [462, 98, 1.02], ascend: [167, 501, 1.85],
};

export class Soundscape {
  private context?: AudioContext;
  private master?: GainNode;
  private body?: OscillatorNode;
  private harmonic?: OscillatorNode;
  private overtone?: GainNode;
  private pan?: StereoPannerNode;
  private lastUpdate = -Infinity;
  get active() { return this.context?.state === 'running'; }

  async start() {
    if (this.context) return this.context.resume();
    const Audio = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Audio) throw new Error('Audio synthesis is unavailable in this browser.');
    const context = this.context = new Audio({ latencyHint: 'interactive' });
    try {
      const activation = context.resume();
      const master = this.master = context.createGain();
      master.gain.value = 0;
      const now = context.currentTime;
      master.connect(context.destination);
      const pan = this.pan = context.createStereoPanner();
      pan.connect(master);
      const body = this.body = context.createOscillator();
      body.frequency.value = 43.65; body.type = 'sine';
      const bodyLevel = context.createGain(); bodyLevel.gain.value = 0.13;
      body.connect(bodyLevel).connect(pan);
      const harmonic = this.harmonic = context.createOscillator();
      harmonic.frequency.value = 130.96;
      const overtone = this.overtone = context.createGain(); overtone.gain.value = 0.018;
      harmonic.connect(overtone).connect(pan);
      body.start(now); harmonic.start(now);
      master.gain.setTargetAtTime(0.32, now, 0.34);
      await activation;
    } catch {
      if (this.context === context) this.stop();
      throw new Error('Audio could not start. Try the sound control again.');
    }
  }

  update(speed: number, deformation: number, x: number) {
    const context = this.context;
    if (!context || context.state !== 'running' || context.currentTime - this.lastUpdate < 0.04) return;
    const now = this.lastUpdate = context.currentTime;
    speed = Math.abs(clamp(speed)); deformation = Math.abs(clamp(deformation));
    this.body?.frequency.setTargetAtTime(43.65 + 5 * deformation, now, 0.16);
    this.harmonic?.frequency.setTargetAtTime(130.96 + speed * 39 + deformation * 21, now, 0.13);
    this.overtone?.gain.setTargetAtTime(0.018 + speed * 0.085 + deformation * 0.045, now, 0.18);
    this.pan?.pan.setTargetAtTime(clamp(x) * 0.66, now, 0.13);
  }

  cue(kind: SoundCue) {
    const context = this.context;
    if (!context || !this.pan || context.state !== 'running') return;
    const [start, end, duration] = intervals[kind];
    const now = context.currentTime;
    for (const [ratio, level] of [[1, 0.16], [2.71, 0.034], [4.13, 0.015]]) {
      const voice = context.createOscillator(), envelope = context.createGain();
      voice.frequency.setValueAtTime(start * ratio, now);
      voice.frequency.exponentialRampToValueAtTime(end * ratio, now + duration * 0.88);
      envelope.gain.setValueAtTime(0.0001, now);
      envelope.gain.exponentialRampToValueAtTime(level, now + 0.024);
      envelope.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      voice.connect(envelope).connect(this.pan);
      voice.onended = () => { voice.disconnect(); envelope.disconnect(); };
      voice.start(now); voice.stop(now + duration + 0.01);
    }
  }

  stop() {
    const context = this.context;
    if (!context) return;
    const master = this.master;
    this.context = this.body = this.harmonic = this.overtone = this.pan = this.master = undefined;
    this.lastUpdate = -Infinity;
    master?.gain.cancelScheduledValues(context.currentTime);
    master?.gain.setTargetAtTime(0, context.currentTime, 0.018);
    setTimeout(() => { void context.close().catch(() => {}); }, 100);
  }
}
