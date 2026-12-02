import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { transformWithOxc } from 'vite'

const source = await readFile(new URL('../src/guidance.ts', import.meta.url), 'utf8')
const { code } = await transformWithOxc(source, 'guidance.ts')
const { deriveGuidance } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))

const file = {
  id: 'file-1',
  name: 'spec.pdf',
  extension: 'PDF',
  size: 1024,
  type: 'application/pdf',
  sha256: 'a'.repeat(64),
}

function makeCtx(overrides = {}) {
  const link = {
    status: 'solo',
    active: true,
    paired: false,
    transferring: false,
    self: null,
    payload: null,
    stagedFiles: [],
    receivedFile: null,
    receivedFiles: [],
    entityPending: null,
    entitySending: false,
    entityRequesting: false,
    edge: 'right',
    inviteUrl: null,
    pairingCode: null,
    queuedFiles: [],
    queuedFileName: null,
    resumeCandidate: null,
    turnConfigured: true,
    issue: null,
    sessionId: null,
    transfers: 0,
    confirmation: null,
    file: {
      phase: 'empty',
      direction: null,
      file: null,
      batch: null,
      batchIndex: 0,
      progress: 0,
      received: 0,
      fileProgress: 0,
      fileReceived: 0,
      speed: 0,
      eta: null,
      error: null,
      connection: 'unavailable',
    },
    ...(overrides.link || {}),
  }
  const gesture = {
    phase: 'off',
    calibrated: false,
    error: null,
    ...(overrides.gesture || {}),
  }
  return { link, gesture, motionActive: false }
}

test('guidance progresses cleanly without repeating completed steps', () => {
  // Solo -> guides pairing first without duplicating hero Connect button
  const solo = deriveGuidance(makeCtx())
  assert.equal(solo.stage, 'STEP 01 · PAIR')
  assert.match(solo.message, /Connect device/i)

  // Solo after loading file -> never tells user to choose files again; prompts Connect device
  const loaded = deriveGuidance(makeCtx({ link: { stagedFiles: [file], payload: file } }))
  assert.equal(loaded.stage, 'PAIR · NEXT')
  assert.doesNotMatch(loaded.message, /choose files/i)
  assert.equal(loaded.action, 'connect')

  // Waiting for guest -> shows pairing code cue, never says click Connect device
  const waiting = deriveGuidance(makeCtx({
    link: { status: 'waiting', self: 'host', pairingCode: 'AB34YZ', inviteUrl: 'https://breach.example/#join=1.2' },
  }))
  assert.equal(waiting.stage, 'PAIR · SCAN OR ENTER')
  assert.match(waiting.message, /AB34YZ/)

  // Paired + staged -> prompts throwing across paired edge
  const ready = deriveGuidance(makeCtx({
    link: {
      status: 'paired',
      self: 'host',
      paired: true,
      active: true,
      edge: 'right',
      stagedFiles: [file],
      payload: file,
      file: {
        phase: 'ready', direction: 'send', file, batch: null, batchIndex: 0,
        progress: 0, received: 0, fileProgress: 0, fileReceived: 0, speed: 0, eta: null, error: null, connection: 'direct',
      },
    },
  }))
  assert.equal(ready.stage, 'THROW · READY')
  assert.match(ready.message, /right edge/i)
  assert.doesNotMatch(ready.message, /connect device/i)
})

test('guidance reflects live camera, calibration, pinch, and error recovery states', () => {
  const perm = deriveGuidance(makeCtx({ gesture: { phase: 'requesting-permission' } }))
  assert.equal(perm.stage, 'CAMERA · PERMISSION')

  const calibrating = deriveGuidance(makeCtx({ gesture: { phase: 'calibrating' } }))
  assert.equal(calibrating.stage, 'GRAB · CALIBRATE')
  assert.match(calibrating.message, /open palm/i)

  const calibrated = deriveGuidance(makeCtx({
    link: { status: 'paired', paired: true, active: true, stagedFiles: [file] },
    gesture: { phase: 'ready', calibrated: true },
  }))
  assert.equal(calibrated.stage, 'THROW · GESTURE')
  assert.doesNotMatch(calibrated.message, /hold an open palm steady/i)

  const pinching = deriveGuidance(makeCtx({
    link: { status: 'paired', paired: true, active: true, edge: 'left', stagedFiles: [file] },
    gesture: { phase: 'pinching', calibrated: true },
  }))
  assert.equal(pinching.stage, 'THROW · HOLDING')
  assert.match(pinching.message, /left edge/i)

  const camBlocked = deriveGuidance(makeCtx({
    gesture: { phase: 'error', calibrated: false, error: 'Camera access is blocked. Allow camera access in browser settings, or use touch.' },
  }))
  assert.equal(camBlocked.stage, 'RECOVERY · CAMERA')
  assert.equal(camBlocked.tone, 'warn')
  assert.equal(camBlocked.action, 'gestures')

  const expired = deriveGuidance(makeCtx({
    link: { issue: { kind: 'expired-session', title: 'Expired', detail: 'Expired' } },
  }))
  assert.equal(expired.stage, 'RECOVERY · PAIRING')
  assert.equal(expired.action, 'open-code')
})
