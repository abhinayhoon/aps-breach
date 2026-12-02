import { icon } from './icons'
import type { LinkView } from './link'
import type { GestureState } from './guidance'

export interface ManualStage {
  id: 'pair' | 'load' | 'grab' | 'throw' | 'receive'
  code: string
  label: string
  title: string
  sentence: string
  detail: string
  altNote: string
  svg: string
}

const STAGES: ManualStage[] = [
  {
    id: 'pair',
    code: '01 / 05',
    label: 'PAIR.',
    title: 'Connect two browser screens',
    sentence:
      'Click Connect device, scan the QR code or enter the 6-character code on your second device, then confirm both security codes match.',
    detail:
      'Set Exit edge toward your second screen. Signaling runs encrypted over WebSockets; file bytes stream peer-to-peer with TURN fallback.',
    altNote: 'Works across separate Wi-Fi and mobile data via HTTPS.',
    svg: `<svg class="manual-svg manual-anim-pair" viewBox="0 0 360 148" fill="none" aria-hidden="true">
      <rect x="20" y="22" width="136" height="96" rx="6" stroke="#62635a" stroke-width="1.2"/>
      <rect x="34" y="36" width="38" height="38" rx="3" stroke="#efefeb" stroke-width="1.1"/>
      <path d="M40 42h9v9h-9zm17 0h9v9h-9zm-17 17h9v9h-9zm17 0h4v4h-4zm5 5h4v4h-4z" stroke="#efefeb" stroke-width="1.2"/>
      <line class="scan-line" x1="34" y1="40" x2="72" y2="40" stroke="#ff7044" stroke-width="1.6"/>
      <text x="82" y="52" fill="#aaa9a4" font-family="Plex,monospace" font-size="8" letter-spacing="1.2">QR / CODE</text>
      <text x="82" y="67" fill="#efefeb" font-family="Plex,monospace" font-size="11" letter-spacing="2">A9K·4M</text>
      <text x="34" y="99" fill="#858580" font-family="Plex,monospace" font-size="7.5" letter-spacing="1">SCREEN 01 · EDGE →</text>
      <line class="edge-beam" x1="156" y1="38" x2="156" y2="102" stroke="#ff7044" stroke-width="2.2"/>
      <path class="pair-link" d="M164 70h74" stroke="#ff7044" stroke-width="1.4" stroke-dasharray="4 4"/>
      <circle class="pair-pulse" cx="201" cy="70" r="4" fill="#ff7044"/>
      <rect x="246" y="18" width="90" height="106" rx="10" stroke="#62635a" stroke-width="1.2"/>
      <rect x="256" y="34" width="70" height="58" rx="3" stroke="#393b34" stroke-width="1"/>
      <rect class="match-pill" x="264" y="53" width="54" height="19" rx="3" fill="#23241f" stroke="#ff7044" stroke-width="1.1"/>
      <text x="291" y="66" text-anchor="middle" fill="#efefeb" font-family="Plex,monospace" font-size="9" letter-spacing="1.5">A9K·4M</text>
      <text x="291" y="110" text-anchor="middle" fill="#858580" font-family="Plex,monospace" font-size="7.5" letter-spacing="1">SCREEN 02</text>
    </svg>`,
  },
  {
    id: 'load',
    code: '02 / 05',
    label: 'LOAD.',
    title: 'Seal files inside the mercury',
    sentence:
      'Click Choose files or drop files onto the field (up to 100 MB per file, 50 files per batch) to absorb them into ENTITY_001.',
    detail:
      'BREACH computes each file’s SHA-256 seal in browser memory before transfer. Either screen can queue files even while waiting for the entity.',
    altNote: 'Add or remove individual files cleanly before throwing.',
    svg: `<svg class="manual-svg manual-anim-load" viewBox="0 0 360 148" fill="none" aria-hidden="true">
      <g stroke="#858580" stroke-width="1">
        <rect class="shard s1" x="62" y="20" width="38" height="24" rx="2.5" fill="#181916" stroke="#efefeb"/>
        <text class="shard s1" x="81" y="35" text-anchor="middle" fill="#efefeb" stroke="none" font-family="Plex,monospace" font-size="7.5">BIN</text>
        <rect class="shard s2" x="260" y="22" width="38" height="24" rx="2.5" fill="#181916" stroke="#efefeb"/>
        <text class="shard s2" x="279" y="37" text-anchor="middle" fill="#efefeb" stroke="none" font-family="Plex,monospace" font-size="7.5">IMG</text>
      </g>
      <ellipse cx="180" cy="118" rx="74" ry="12" stroke="#42433d" stroke-width="1"/>
      <circle class="core-ring" cx="180" cy="76" r="32" stroke="#ff7044" stroke-width="1.4" stroke-dasharray="140 62"/>
      <circle class="core-orb" cx="180" cy="76" r="22" fill="url(#chromeGrad)" stroke="#efefeb" stroke-width="1"/>
      <text x="180" y="139" text-anchor="middle" fill="#aaa9a4" font-family="Plex,monospace" font-size="8" letter-spacing="1.3">SHA-256 SEALING · UP TO 50 FILES</text>
      <defs>
        <radialGradient id="chromeGrad" cx="35%" cy="30%" r="70%">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="50%" stop-color="#9b9d94"/>
          <stop offset="100%" stop-color="#22231e"/>
        </radialGradient>
      </defs>
    </svg>`,
  },
  {
    id: 'grab',
    code: '03 / 05',
    label: 'GRAB.',
    title: 'Calibrate open palm, then pinch',
    sentence:
      'Open Gestures, hold an open palm briefly (~0.15s) until calibrated, then touch your thumb and index finger together anywhere to grab the mercury.',
    detail:
      'Camera frames run strictly inside an on-device worker and never leave your browser. Move your pinched hand to steer the sculpture.',
    altNote: 'Alternative: press and drag with mouse, touch, or Arrow keys.',
    svg: `<svg class="manual-svg manual-anim-grab" viewBox="0 0 360 148" fill="none" aria-hidden="true">
      <path d="M52 38V24h14M148 38V24h-14M52 106v14h14M148 106v14h-14" stroke="#62635a" stroke-width="1.2"/>
      <g stroke="#efefeb" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
        <path d="M100 105V66m0 0-12-18m12 18V41m0 25 11-22m-11 22 20-16m-20 35-18-10"/>
        <circle cx="88" cy="48" r="2" fill="#efefeb"/>
        <circle cx="100" cy="41" r="2" fill="#efefeb"/>
        <circle cx="111" cy="44" r="2" fill="#efefeb"/>
        <circle cx="120" cy="50" r="2" fill="#efefeb"/>
        <circle cx="82" cy="75" r="2" fill="#efefeb"/>
      </g>
      <text x="100" y="136" text-anchor="middle" fill="#aaa9a4" font-family="Plex,monospace" font-size="7.5" letter-spacing="1">1 · OPEN PALM (0.15S)</text>
      <path d="M168 74h28m-5-4 5 4-5 4" stroke="#62635a" stroke-width="1.2"/>
      <circle class="pinch-orb" cx="272" cy="64" r="14" fill="url(#chromeGrad2)" stroke="#efefeb" stroke-width="1"/>
      <circle class="pinch-ring" cx="254" cy="64" r="11" stroke="#ff7044" stroke-width="1.4"/>
      <g stroke="#efefeb" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M244 106c-4-16 0-29 10-42"/>
        <path d="M250 106c8-13 10-28 4-42"/>
        <path d="M258 106c9-10 14-20 12-28"/>
        <circle cx="254" cy="64" r="2.6" fill="#ff7044" stroke="none"/>
      </g>
      <text x="262" y="136" text-anchor="middle" fill="#ff7044" font-family="Plex,monospace" font-size="7.5" letter-spacing="1">2 · PINCH THUMB + INDEX</text>
      <defs>
        <radialGradient id="chromeGrad2" cx="35%" cy="30%" r="70%">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="55%" stop-color="#8b8d84"/>
          <stop offset="100%" stop-color="#22231e"/>
        </radialGradient>
      </defs>
    </svg>`,
  },
  {
    id: 'throw',
    code: '04 / 05',
    label: 'THROW.',
    title: 'Flick and release across the edge',
    sentence:
      'Swing your pinched hand toward the glowing paired edge and open your fingers to release—or flick a brisk open palm across the field.',
    detail:
      'Wrist momentum survives release automatically. You can also drag the mercury straight into the edge rail, tap Arrow keys, or click Send entity.',
    altNote: 'Point the exit edge in Device link toward your second screen.',
    svg: `<svg class="manual-svg manual-anim-throw" viewBox="0 0 360 148" fill="none" aria-hidden="true">
      <line x1="286" y1="20" x2="286" y2="124" stroke="#ff7044" stroke-width="2.4"/>
      <line x1="286" y1="20" x2="286" y2="124" stroke="#ff7044" stroke-opacity=".28" stroke-width="10"/>
      <path d="M84 72h186" stroke="#62635a" stroke-width="1.2" stroke-dasharray="4 5"/>
      <g class="throw-hand" stroke="#efefeb" stroke-width="1.4" stroke-linecap="round">
        <path d="M78 108c-2-18 5-31 18-38m-10 38c9-14 14-27 10-38m2 38c11-11 16-20 14-28"/>
        <circle cx="96" cy="70" r="2.5" fill="#ff7044" stroke="none"/>
      </g>
      <circle class="throw-orb" cx="224" cy="72" r="16" fill="url(#chromeGrad3)" stroke="#efefeb" stroke-width="1"/>
      <text x="148" y="137" text-anchor="middle" fill="#aaa9a4" font-family="Plex,monospace" font-size="7.5" letter-spacing="1.1">FLICK TOWARD EDGE + OPEN FINGERS</text>
      <text x="297" y="75" fill="#ff7044" font-family="Plex,monospace" font-size="7.5" letter-spacing="1">EDGE</text>
      <defs>
        <radialGradient id="chromeGrad3" cx="35%" cy="30%" r="70%">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="55%" stop-color="#8b8d84"/>
          <stop offset="100%" stop-color="#22231e"/>
        </radialGradient>
      </defs>
    </svg>`,
  },
  {
    id: 'receive',
    code: '05 / 05',
    label: 'RECEIVE.',
    title: 'Verify SHA-256 & save natively',
    sentence:
      'Review the incoming file details on your second screen and tap Accept; BREACH checks SHA-256 integrity, empties the sphere, and unlocks Download or Share.',
    detail:
      'Ownership moves to the receiving screen automatically—ready for you to choose new files and throw them right back without reconnecting.',
    altNote: 'Transient network drops checkpoint progress so you can resume.',
    svg: `<svg class="manual-svg manual-anim-receive" viewBox="0 0 360 148" fill="none" aria-hidden="true">
      <line x1="74" y1="22" x2="74" y2="122" stroke="#ff7044" stroke-width="2"/>
      <rect x="86" y="20" width="248" height="106" rx="7" stroke="#62635a" stroke-width="1.2"/>
      <circle class="arrive-orb" cx="136" cy="70" r="18" fill="url(#chromeGrad4)" stroke="#efefeb" stroke-width="1"/>
      <rect x="174" y="42" width="142" height="18" rx="3" fill="#1b1c18" stroke="#3c3e35"/>
      <rect class="recv-bar" x="176" y="44" width="138" height="14" rx="2" fill="#a8db94" fill-opacity=".22"/>
      <text x="245" y="54" text-anchor="middle" fill="#a8db94" font-family="Plex,monospace" font-size="8" letter-spacing="1.2">SHA-256 VERIFIED</text>
      <rect x="174" y="72" width="68" height="24" rx="3" fill="#252621" stroke="#4d4f45"/>
      <text x="208" y="87" text-anchor="middle" fill="#efefeb" font-family="Instrument,sans-serif" font-size="9.5" font-weight="600">Download</text>
      <rect x="248" y="72" width="68" height="24" rx="3" fill="#ff7044"/>
      <text x="282" y="87" text-anchor="middle" fill="#191711" font-family="Instrument,sans-serif" font-size="9.5" font-weight="600">Share</text>
      <text x="210" y="139" text-anchor="middle" fill="#aaa9a4" font-family="Plex,monospace" font-size="7.5" letter-spacing="1.2">ENTITY READY FOR RETURN THROW</text>
      <defs>
        <radialGradient id="chromeGrad4" cx="35%" cy="30%" r="70%">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="55%" stop-color="#8b8d84"/>
          <stop offset="100%" stop-color="#22231e"/>
        </radialGradient>
      </defs>
    </svg>`,
  },
]

export interface ManualHooks {
  onOpen?(): void
  onComplete?(): void
  onConnect(): void
  onChooseFiles(): void
  onEnableGestures(): void
  onClose(skipped: boolean): void
}

export class FieldManual {
  private index = 0
  private animationRun = 0
  private lastLink: LinkView | null = null
  private lastGesture: GestureState | null = null
  private returnFocus: HTMLElement | null = null
  private visited = new Set<number>()

  constructor(
    private root: HTMLElement,
    private hooks: ManualHooks,
  ) {
    this.root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        this.close(false)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        this.next()
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        this.back()
      }
    })
  }

  get isOpen() {
    return !this.root.hidden
  }

  open(stageIndex?: number) {
    const opening = !this.isOpen
    if (opening) this.visited.clear()
    if (typeof stageIndex === 'number' && stageIndex >= 0 && stageIndex < STAGES.length) {
      this.index = stageIndex
    } else if (this.lastLink) {
      // Open cleanly at the first uncompleted stage
      this.index = this.recommendedStage(this.lastLink, this.lastGesture)
    } else {
      this.index = 0
    }
    this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    this.root.hidden = false
    if (opening) this.hooks.onOpen?.()
    this.render()
    this.root.scrollTop = 0
    this.root.querySelector<HTMLButtonElement>('#manual-next:not(:disabled), #manual-close')?.focus({ preventScroll: true })
  }

  close(skipped = false) {
    if (this.root.hidden) return
    this.root.hidden = true
    if (skipped) {
      try { localStorage.setItem('aps.breach.manual.dismissed', '1') } catch {}
    }
    this.hooks.onClose(skipped)
    this.returnFocus?.focus()
    this.returnFocus = null
  }

  next() {
    if (this.index + 1 < STAGES.length) {
      this.index++
      this.render()
    }
  }

  back() {
    if (this.index > 0) {
      this.index--
      this.render()
    }
  }

  replay() {
    this.animationRun++
    this.render()
  }

  syncState(link: LinkView, gesture: GestureState) {
    this.lastLink = link
    this.lastGesture = gesture
    if (this.isOpen) this.updateStatusBadge()
  }

  private recommendedStage(link: LinkView, gesture: GestureState | null): number {
    if (!link.paired) return 0
    const loaded = link.stagedFiles.length > 0 || link.queuedFiles.length > 0
    if (!loaded && !link.transfers) return 1
    if (gesture?.phase !== 'ready' && gesture?.phase !== 'pinching' && !link.transfers) return 2
    if (!link.transfers) return 3
    return 4
  }

  private stageStatus(stageId: ManualStage['id']): { done: boolean; label: string } {
    const l = this.lastLink
    const g = this.lastGesture
    if (!l) return { done: false, label: 'Ready' }
    switch (stageId) {
      case 'pair':
        if (l.paired) return { done: true, label: 'Completed · Devices linked' }
        if (l.status === 'waiting') return { done: false, label: 'In progress · Waiting for second screen' }
        return { done: false, label: 'Pending · No device paired' }
      case 'load':
        if (l.stagedFiles.length) return { done: true, label: `Completed · ${l.stagedFiles.length} file${l.stagedFiles.length > 1 ? 's' : ''} loaded` }
        if (l.queuedFiles.length) return { done: true, label: `Completed · ${l.queuedFiles.length} queued` }
        if (l.transfers > 0) return { done: true, label: 'Completed · Transfer sent' }
        return { done: false, label: 'Optional · Choose files or test empty entity' }
      case 'grab':
        if (g?.calibrated && (g.phase === 'ready' || g.phase === 'pinching')) {
          return { done: true, label: g.phase === 'pinching' ? 'Active · Pinch grip locked' : 'Completed · Hand calibrated' }
        }
        if (g?.phase === 'calibrating') return { done: false, label: 'Calibrating · Show open palm briefly' }
        if (g?.phase === 'error') return { done: false, label: 'Camera unavailable · Use mouse or touch' }
        return { done: false, label: 'Camera optional · Mouse/touch always active' }
      case 'throw':
        if (['awaiting', 'sending'].includes(l.file.phase) && l.file.direction === 'send') {
          return { done: false, label: 'In progress · Launching across edge' }
        }
        if (l.transfers > 0) return { done: true, label: 'Completed · Edge handoff verified' }
        return { done: false, label: l.paired ? `Paired edge: ${l.edge}` : 'Pair screens to throw' }
      case 'receive':
        if (l.receivedFiles.length) return { done: true, label: `Completed · ${l.receivedFiles.length} SHA-256 verified` }
        if (['receiving', 'verifying'].includes(l.file.phase)) return { done: false, label: 'In progress · Verifying bytes' }
        return { done: false, label: 'Receiver confirms before download' }
    }
  }

  private updateStatusBadge() {
    const stage = STAGES[this.index]
    const status = this.stageStatus(stage.id)
    const pill = this.root.querySelector<HTMLElement>('#manual-live-state')
    if (pill) {
      pill.textContent = status.label
      pill.dataset.done = String(status.done)
    }
    this.root.querySelectorAll<HTMLButtonElement>('[data-step]').forEach((btn, idx) => {
      btn.classList.toggle('done', this.stageStatus(STAGES[idx].id).done)
    })
  }

  private render() {
    if (this.visited.size < STAGES.length) {
      this.visited.add(this.index)
      if (this.visited.size === STAGES.length) this.hooks.onComplete?.()
    }
    const stage = STAGES[this.index]
    const status = this.stageStatus(stage.id)
    const quickAction =
      stage.id === 'pair' && !this.lastLink?.paired
        ? { id: 'manual-try', label: 'Open Connect device', run: () => this.hooks.onConnect() }
        : stage.id === 'load'
          ? { id: 'manual-try', label: 'Choose files', run: () => this.hooks.onChooseFiles() }
          : stage.id === 'grab' && !this.lastGesture?.calibrated
            ? { id: 'manual-try', label: 'Enable Gestures', run: () => this.hooks.onEnableGestures() }
            : null

    const dots = STAGES.map((s, idx) => {
      const done = this.stageStatus(s.id).done
      return `<button type="button" class="manual-step${idx === this.index ? ' current' : ''}${done ? ' done' : ''}" data-step="${idx}" aria-label="Stage ${idx + 1}: ${s.label}" aria-current="${idx === this.index ? 'step' : 'false'}"><span class="mono">0${idx + 1}</span><span>${s.label}</span></button>`
    }).join('')

    this.root.innerHTML = `
      <div class="manual-head">
        <span class="eyebrow mono">FIELD MANUAL / 001</span>
        <span class="mono manual-counter" id="manual-stage-code">${stage.code}</span>
        <button type="button" class="square x" id="manual-x" aria-label="Close field manual">${icon('close', 16)}</button>
      </div>
      <nav class="manual-steps" aria-label="Field manual stages">${dots}</nav>
      <div class="manual-plate" data-run="${this.animationRun}">${stage.svg}</div>
      <div class="manual-body">
        <div class="manual-title-row">
          <strong class="manual-stage-name mono">${stage.label}</strong>
          <span class="manual-live-state mono" id="manual-live-state" data-done="${status.done}">${status.label}</span>
        </div>
        <h2>${stage.title}</h2>
        <p>${stage.sentence}</p>
        <p class="manual-detail">${stage.detail}</p>
        <div class="manual-alt mono">${stage.altNote}</div>
      </div>
      <div class="manual-foot">
        <div class="manual-controls-left">
          <button type="button" class="secondary" id="manual-back"${this.index === 0 ? ' disabled' : ''}>Back</button>
          <button type="button" class="secondary" id="manual-replay">${icon('replay', 14)}Replay</button>
          ${quickAction ? `<button type="button" class="plain manual-try" id="${quickAction.id}">${quickAction.label}</button>` : ''}
        </div>
        <div class="manual-controls-right">
          <button type="button" class="plain" id="manual-skip">Skip</button>
          <button type="button" class="secondary" id="manual-close">Close</button>
          <button type="button" class="primary" id="manual-next"${this.index === STAGES.length - 1 ? ' disabled' : ''}>Next</button>
        </div>
      </div>
    `

    this.root.querySelectorAll<HTMLButtonElement>('[data-step]').forEach((btn) => {
      btn.onclick = () => {
        this.index = Number(btn.dataset.step)
        this.render()
      }
    })
    this.root.querySelector<HTMLButtonElement>('#manual-back')!.onclick = () => this.back()
    this.root.querySelector<HTMLButtonElement>('#manual-next')!.onclick = () => this.next()
    this.root.querySelector<HTMLButtonElement>('#manual-replay')!.onclick = () => this.replay()
    this.root.querySelector<HTMLButtonElement>('#manual-skip')!.onclick = () => this.close(true)
    this.root.querySelector<HTMLButtonElement>('#manual-close')!.onclick = () => this.close(false)
    this.root.querySelector<HTMLButtonElement>('#manual-x')!.onclick = () => this.close(false)
    if (quickAction) {
      this.root.querySelector<HTMLButtonElement>('#manual-try')!.onclick = quickAction.run
    }
  }
}
