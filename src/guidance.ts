import type { LinkView } from './link'

export type GesturePhase =
  | 'off'
  | 'requesting-permission'
  | 'loading-tracker'
  | 'calibrating'
  | 'ready'
  | 'hand-lost'
  | 'pinching'
  | 'error'

export interface GestureState {
  phase: GesturePhase
  calibrated: boolean
  error: string | null
}

export interface GuidanceContext {
  link: LinkView
  gesture: GestureState
  motionActive: boolean
}

export type GuidanceAction =
  | 'connect'
  | 'choose-files'
  | 'gestures'
  | 'request-entity'
  | 'send-entity'
  | 'restart-ice'
  | 'retry-channel'
  | 'open-code'
  | 'new-qr'
  | 'download'

export interface GuidanceCue {
  stage: string
  message: string
  tone: 'neutral' | 'active' | 'warn'
  actionLabel?: string
  action?: GuidanceAction
}

/**
 * Derive a single nonintrusive cue strictly from genuine application state.
 * Never instructs the user to perform a step that has already succeeded.
 */
export function deriveGuidance(ctx: GuidanceContext): GuidanceCue {
  const { link, gesture } = ctx
  const edge = link.edge
  const hasStaged = link.stagedFiles.length > 0
  const hasQueued = link.queuedFiles.length > 0
  const hasReceived = link.receivedFiles.length > 0
  const fPhase = link.file.phase

  // 1. Real link / transport / pairing failures take highest recovery priority
  if (link.issue) {
    switch (link.issue.kind) {
      case 'website-unreachable':
        return {
          stage: 'RECOVERY · OFFLINE',
          tone: 'warn',
          message: 'Internet offline. Reconnect to Wi-Fi or mobile data to resume.',
        }
      case 'invalid-link':
      case 'expired-session':
        return {
          stage: 'RECOVERY · PAIRING',
          tone: 'warn',
          message: 'Session link invalid or expired. Start a fresh QR or enter a 6-character code.',
          actionLabel: 'Enter code',
          action: 'open-code',
        }
      case 'signaling-unavailable':
      case 'peer-disconnected':
        return {
          stage: 'RECOVERY · LINK',
          tone: 'warn',
          message: 'Signaling disconnected. Keep both screens open or create a new link.',
          actionLabel: 'Device link',
          action: 'connect',
        }
      case 'webrtc-failed':
        return {
          stage: 'RECOVERY · ROUTE',
          tone: 'warn',
          message: 'Peer route blocked. Restart ICE or retry the private transfer channel.',
          actionLabel: 'Restart ICE',
          action: 'restart-ice',
        }
      case 'channel-unavailable':
        return {
          stage: 'RECOVERY · CHANNEL',
          tone: 'warn',
          message: 'Data channel closed. Retry the private channel from Device link.',
          actionLabel: 'Retry channel',
          action: 'retry-channel',
        }
    }
  }

  // 2. Real camera / hand-tracking failures & hand-loss recovery
  if (gesture.phase === 'error') {
    const err = gesture.error || ''
    const hint = /blocked|permission/i.test(err)
      ? 'Camera permission blocked. Allow camera in browser settings, or drag with pointer/touch.'
      : /no camera/i.test(err)
        ? 'No camera found. Drag with mouse, touch, or Arrow keys instead.'
        : /https|localhost/i.test(err)
          ? 'Camera gestures require HTTPS. Drag with touch or mouse on this page.'
          : 'Camera tracking interrupted. Retry Gestures, or drag with mouse/touch.'
    return {
      stage: 'RECOVERY · CAMERA',
      tone: 'warn',
      message: hint,
      actionLabel: 'Retry gestures',
      action: 'gestures',
    }
  }

  if (gesture.phase === 'hand-lost') {
    return {
      stage: 'RECOVERY · HAND',
      tone: 'warn',
      message: 'Hand out of view. Hold an open palm briefly (~0.15s) to lock again, or use pointer.',
    }
  }

  // 3. Interrupted transfer recovery (genuine file phase)
  if ((fPhase === 'cancelled' || fPhase === 'failed') && link.file.error) {
    return {
      stage: 'RECOVERY · TRANSFER',
      tone: 'warn',
      message: link.resumeCandidate
        ? 'Interrupted transfer saved. Throw again to resume from checkpoint.'
        : link.file.error,
    }
  }

  // 4. Live camera acquisition / calibration progression
  if (gesture.phase === 'requesting-permission') {
    return {
      stage: 'CAMERA · PERMISSION',
      tone: 'active',
      message: 'Approve camera access in your browser prompt. Frames stay strictly on this device.',
    }
  }
  if (gesture.phase === 'loading-tracker') {
    return {
      stage: 'CAMERA · INIT',
      tone: 'active',
      message: 'Loading local hand landmark model in worker…',
    }
  }
  if (gesture.phase === 'calibrating') {
    return {
      stage: 'GRAB · CALIBRATE',
      tone: 'active',
      message: 'Hold an open palm steady in camera view (~0.15s) to set your center.',
    }
  }

  // 5. Active transfer & handshake states
  if (fPhase === 'awaiting' && link.file.direction === 'receive') {
    return {
      stage: 'RECEIVE · CONFIRM',
      tone: 'active',
      message: link.resumeCandidate
        ? 'Resumable incoming transfer. Tap Accept in the popup to continue.'
        : 'Incoming throw arrived. Review details and tap Accept to verify SHA-256.',
    }
  }
  if (link.entityPending === 'offer') {
    return {
      stage: 'RECEIVE · ENTITY',
      tone: 'active',
      message: 'Peer is passing control of the entity. Confirm Accept entity to take over.',
    }
  }
  if (link.entityPending === 'request') {
    return {
      stage: 'PAIR · HANDOFF',
      tone: 'active',
      message: 'Your peer requested the entity. Grant or keep it in the open dialog.',
    }
  }
  if (fPhase === 'receiving' || fPhase === 'verifying') {
    return {
      stage: fPhase === 'verifying' ? 'RECEIVE · VERIFY' : 'RECEIVE · STREAM',
      tone: 'active',
      message:
        fPhase === 'verifying'
          ? 'Checking SHA-256 fingerprint before saving receipt…'
          : 'Receiving chunks directly over WebRTC… Keep both screens open.',
    }
  }
  if (fPhase === 'awaiting' && link.file.direction === 'send') {
    return {
      stage: 'THROW · AWAITING',
      tone: 'active',
      message: 'Offer sent across edge. Tap Accept on the receiving screen.',
    }
  }
  if (fPhase === 'sending') {
    return {
      stage: 'THROW · SENDING',
      tone: 'active',
      message: 'Streaming verified chunks through encrypted peer channel…',
    }
  }
  if (fPhase === 'hashing') {
    return {
      stage: 'LOAD · SEALING',
      tone: 'active',
      message: 'Sealing SHA-256 fingerprint locally before transfer…',
    }
  }

  // 6. Pairing progression (only when not yet paired)
  if (link.confirmation) {
    return {
      stage: 'PAIR · VERIFY',
      tone: 'active',
      message: `Confirm security code ${link.confirmation} matches on both screens.`,
      actionLabel: link.self === 'host' ? 'Confirm match' : undefined,
      action: link.self === 'host' ? 'connect' : undefined,
    }
  }
  if (link.status === 'waiting') {
    return {
      stage: 'PAIR · SCAN OR ENTER',
      tone: 'active',
      message: link.pairingCode
        ? `Scan the QR code on your second device or enter code ${link.pairingCode}.`
        : 'Scan the QR code on your second browser to link screens.',
      actionLabel: 'Show QR / code',
      action: 'connect',
    }
  }
  if (link.status === 'connecting' || link.status === 'reconnecting') {
    return {
      stage: 'PAIR · RECONNECTING',
      tone: 'active',
      message: 'Connecting to signaling relay… Keep this screen open.',
    }
  }

  // 7. Gesture ready / pinching once calibrated
  if (gesture.phase === 'pinching') {
    if (link.paired && link.active) {
      return {
        stage: 'THROW · HOLDING',
        tone: 'active',
        message: `Move toward the glowing ${edge} edge and open your fingers cleanly to throw.`,
      }
    }
    return {
      stage: 'GRAB · HOLDING',
      tone: 'active',
      message: hasStaged
        ? 'Entity gripped. Pair a device to throw loaded files across screens.'
        : 'Entity gripped. Release with momentum to sculpt, or pair a device to throw.',
    }
  }
  if (gesture.phase === 'ready') {
    if (link.paired && link.active) {
      return {
        stage: hasStaged ? 'THROW · GESTURE' : 'LOAD · GESTURE',
        tone: 'active',
        message: hasStaged
          ? `Pinch thumb & index to grab and flick toward ${edge} edge—or wave an open palm briskly.`
          : 'Hand ready. Choose files first, or pinch and flick to pass the empty entity.',
        actionLabel: hasStaged ? undefined : 'Choose files',
        action: hasStaged ? undefined : 'choose-files',
      }
    }
    return {
      stage: 'GRAB · CALIBRATED',
      tone: 'active',
      message: hasStaged
        ? 'Hand calibrated. Connect a device to throw your staged files.'
        : 'Hand calibrated. Pinch thumb + index to sculpt, or Connect device to pair.',
      actionLabel: 'Connect device',
      action: 'connect',
    }
  }

  // 8. Paired steady-state workflow (never prompts to pair again!)
  if (link.paired) {
    if (link.file.connection === 'connecting') {
      return {
        stage: 'PAIR · CHANNEL',
        tone: 'active',
        message: 'Establishing encrypted peer-to-peer path…',
      }
    }
    if (link.active) {
      if (hasStaged) {
        return {
          stage: 'THROW · READY',
          tone: 'active',
          message: `Drag or flick the mercury toward the glowing ${edge} edge to transfer.`,
          actionLabel: 'Send now',
          action: 'send-entity',
        }
      }
      if (fPhase === 'complete' && hasReceived) {
        return {
          stage: 'RECEIVE · COMPLETE',
          tone: 'active',
          message: 'SHA-256 verified. Save below, or choose files to throw back.',
          actionLabel: link.receivedFiles.length > 1 ? 'Download all' : 'Download',
          action: 'download',
        }
      }
      return {
        stage: 'LOAD · NEXT',
        tone: 'neutral',
        message: 'Linked. Choose files (or drop here) to load, or drag across the edge.',
        actionLabel: 'Choose files',
        action: 'choose-files',
      }
    }
    // Peer currently holds the entity
    if (hasQueued) {
      return {
        stage: 'LOAD · QUEUED',
        tone: 'neutral',
        message: `${link.queuedFiles.length} file${link.queuedFiles.length > 1 ? 's' : ''} queued. Request entity or wait for peer transfer.`,
        actionLabel: link.entityRequesting ? undefined : 'Request entity',
        action: link.entityRequesting ? undefined : 'request-entity',
      }
    }
    return {
      stage: hasReceived ? 'RECEIVE · SAVED' : 'PAIR · WAITING',
      tone: 'neutral',
      message: hasReceived
        ? 'Receipt verified. Save below, choose files to queue, or request the entity back.'
        : 'Peer holds the entity. Choose files to queue, accept an offer, or request control.',
      actionLabel: link.entityRequesting ? undefined : 'Request entity',
      action: link.entityRequesting ? undefined : 'request-entity',
    }
  }

  // 9. Solo initial state (respect already-staged files)
  if (hasStaged) {
    return {
      stage: 'PAIR · NEXT',
      tone: 'active',
      message: `${link.stagedFiles.length} file${link.stagedFiles.length > 1 ? 's' : ''} sealed. Next: Connect device to open a QR link.`,
      actionLabel: 'Connect device',
      action: 'connect',
    }
  }

  return {
    stage: 'STEP 01 · PAIR',
    tone: 'neutral',
    message: 'Click Connect device to link another screen, or Choose files first.',
  }
}
