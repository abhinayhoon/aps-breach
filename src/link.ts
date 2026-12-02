import {
  canPreview,
  CHUNK_BYTES,
  decodeChunk,
  describe,
  describeBatch,
  emptyTransfer,
  encodeChunk,
  MAX_FILE_BYTES,
  MAX_BATCH_BYTES,
  MAX_BATCH_FILES,
  sha256,
  type BatchDescriptor,
  type FileDescriptor,
  type TransferView,
} from './transfer'

export type Edge = 'left' | 'right' | 'top' | 'bottom'
export type Role = 'host' | 'guest'
export type LinkIssueKind =
  | 'website-unreachable'
  | 'invalid-link'
  | 'expired-session'
  | 'signaling-unavailable'
  | 'peer-disconnected'
  | 'webrtc-failed'
  | 'channel-unavailable'
export interface LinkIssue {
  kind: LinkIssueKind
  title: string
  detail: string
}
export interface EntityState {
  x: number
  y: number
  vx: number
  vy: number
  angle: number
  spin: number
  stretch: number
  fragment: number
  phase: number
  interaction: 'idle' | 'grab' | 'suspended'
}
export interface LinkView {
  status:
    'solo' | 'connecting' | 'waiting' | 'paired' | 'reconnecting' | 'error'
  active: boolean
  paired: boolean
  transferring: boolean
  self: Role | null
  payload: FileDescriptor | null
  /** All staged file descriptors for multi-file transfer */
  stagedFiles: FileDescriptor[]
  receivedFile: FileDescriptor | null
  /** All received file descriptors after a batch transfer */
  receivedFiles: FileDescriptor[]
  entityPending: 'offer' | 'request' | null
  entitySending: boolean
  entityRequesting: boolean
  edge: Edge
  inviteUrl: string | null
  pairingCode: string | null
  /** Files currently queued while waiting for entity ownership */
  queuedFiles: FileDescriptor[]
  queuedFileName: string | null
  /** Non-null when an incoming offer matches a locally saved partial receipt */
  resumeCandidate: {
    batchKey: string
    completedCount: number
    totalCount: number
    receivedBytes: number
    totalSize: number
  } | null
  turnConfigured: boolean
  issue: LinkIssue | null
  sessionId: string | null
  transfers: number
  file: TransferView
  confirmation?: string | null
}
type LinkEvent =
  | 'pairing_started' | 'pairing_success' | 'pairing_failed'
  | 'transfer_started' | 'transfer_success' | 'transfer_failed' | 'download_completed'

export interface LinkHooks {
  onAnalytics?(event: LinkEvent): void
  onChange(view: LinkView): void
  onReceive(
    state: EntityState,
    entryEdge: Edge,
    reason: 'transfer' | 'restore',
  ): void
  onIncomingFile(file: FileDescriptor, files: FileDescriptor[]): void
  onIncomingEntity(tx: string): void
  onEntityRequest(tx: string): void
  onError(message: string): void
}
type Auth =
  | { type: 'create'; key: string; edge: Edge }
  | { type: 'join'; id: string; invite: string; key: string }
  | { type: 'join-code'; code: string; key: string }
  | { type: 'resume'; id: string; role: Role; key: string }
type Snapshot = {
  confirmation?: string | null
  type: 'snapshot'
  reason: string
  id: string
  role: Role
  epoch: number
  owner: Role
  state: EntityState
  online: boolean
  claimed: boolean
  pending: string | null
  pendingKind?: 'file' | 'entity-offer' | 'entity-request' | null
  pendingFrom?: Role | null
  edge: Edge
  entry: Edge
  transfers: number
  inviteUrl: string | null
  pairingCode?: string | null
}
type Signal = {
  type: 'signal'
  data: {
    description?: RTCSessionDescriptionInit
    candidate?: RTCIceCandidateInit | null
    restart?: true
    iceRestart?: true
  }
}
type Packet =
  | { type: 'welcome'; id: string; role: Role; iceServers?: RTCIceServer[] }
  | { type: 'ice-config'; servers: RTCIceServer[] }
  | Snapshot
  | {
      type: 'file-offer'
      tx: string
      epoch: number
      file: FileDescriptor
      files?: FileDescriptor[]
      state: EntityState
    }
  | {
      type: 'file-accepted'
      tx: string
      epoch: number
      resumeFileIndex?: number
      resumeBytes?: number
      resumeSequence?: number
    }
  | { type: 'file-cancelled'; tx: string; message: string }
  | { type: 'entity-result'; tx: string; message: string }
  | Signal
  | { type: 'error'; code?: string; message: string }
  | { type: 'ended' | 'busy'; message: string }
  | { type: 'beat' }
type RuntimeConfig = {
  iceServers?: RTCIceServer[]
  maxFileBytes?: number
  maxBatchBytes?: number
  turnConfigured?: boolean
  signalUrl?: string
  publicOrigin?: string
}
const runtime = (window as Window & { __BREACH_RUNTIME__?: RuntimeConfig })
  .__BREACH_RUNTIME__
const storageKey = 'aps.breach.transfer.session.v2'
const initial = (): LinkView => ({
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
  turnConfigured: Boolean(runtime?.turnConfigured),
  issue: null,
  sessionId: null,
  transfers: 0,
  file: emptyTransfer(),
})
const randomKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

function readAuth(): Auth | null {
  try {
    const auth = JSON.parse(sessionStorage.getItem(storageKey) || 'null')
    if (
      auth &&
      ['create', 'resume', 'join', 'join-code'].includes(auth.type) &&
      typeof auth.key === 'string'
    )
      return auth
  } catch {}
  return null
}
function saveAuth(auth: Auth | null) {
  try {
    if (auth) sessionStorage.setItem(storageKey, JSON.stringify(auth))
    else sessionStorage.removeItem(storageKey)
  } catch {}
}
function usableDescriptor(value: unknown): value is FileDescriptor {
  const file = value as FileDescriptor
  return (
    !!file &&
    typeof file.id === 'string' &&
    typeof file.name === 'string' &&
    file.name.length > 0 &&
    file.name.length <= 1024 &&
    !/[\0\r\n]/.test(file.name) &&
    typeof file.extension === 'string' &&
    typeof file.type === 'string' &&
    Number.isInteger(file.size) &&
    file.size >= 0 &&
    file.size <= MAX_FILE_BYTES &&
    /^[a-f0-9]{64}$/.test(file.sha256)
  )
}

/**
 * Resolve the WebSocket signaling URL.
 * Priority: SIGNAL_URL runtime config > same-origin relative path
 */
function resolveSignalUrl(): string {
  if (runtime?.signalUrl) {
    const url = new URL(runtime.signalUrl, location.href)
    if (url.protocol === 'https:') url.protocol = 'wss:'
    else if (url.protocol === 'http:') url.protocol = 'ws:'
    else if (!['ws:', 'wss:'].includes(url.protocol))
      throw new Error('SIGNAL_URL must use HTTP(S) or WebSocket(S).')
    if (location.protocol === 'https:' && url.protocol !== 'wss:')
      throw new Error('Secure pages require a secure WSS signaling address.')
    const path = url.pathname.replace(/\/+$/, '')
    if (!path.endsWith('/socket')) url.pathname = path + '/socket'
    return url.toString()
  }
  const url = new URL('/socket', location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

/** Default free STUN servers for client-side fallback */
const FREE_STUN: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
]

type FileEntry = { file: File; descriptor: FileDescriptor }
type PartialCheckpoint = {
  batchKey: string
  completedFiles: File[]
  currentIndex: number
  currentChunks: ArrayBuffer[]
  currentBytes: number
  currentSequence: number
}

/** Pairing/signaling stays on the authenticated relay. File bytes use WebRTC only. */
export class Link {
  view = initial()
  private readonly hooks: LinkHooks
  private ws: WebSocket | null = null
  private auth: Auth | null = null
  private timer = 0
  private heartbeat = 0
  private attempts = 0
  private lastBeat = 0
  private lastPublish = -Infinity
  private epoch = 0
  private settle: {
    resolve(url: string): void
    reject(err: Error): void
  } | null = null
  private pairing: Promise<string> | null = null
  private latest: EntityState | null = null
  private outgoing = false
  private stopped = false
  private started = false
  private down = false
  private stagedEntries: FileEntry[] = []
  private queuedEntries: FileEntry[] = []
  private receivedFileList: File[] = []
  private activeBatchFiles: FileDescriptor[] = []
  private batchIndex = 0
  private completedBatchBytes = 0
  private fileReceivedBytes = 0
  private sessionResumeBytes = 0
  private partialReceivedFiles: (File | null)[] = []
  private partialCheckpoint: PartialCheckpoint | null = null
  private resumeAtIndex = -1
  private resumeOffsetBytes = 0
  private resumeStartSeq = 0
  private verifiedResolver: ((ok: boolean) => void) | null = null
  private queueRevision = 0
  private entityTx: string | null = null
  private transferId: string | null = null
  private receivedChunks: ArrayBuffer[] = []
  private expectedSequence = 0
  private receivedBytes = 0
  private streamTx: string | null = null
  private streamFileIndex = -1
  private lastAck = 0
  private sentBytes = 0
  private confirmedBytes = 0
  private startedAt = 0
  private transferTimer = 0
  private pumping = false
  private pumpSeq = 0
  private pc: RTCPeerConnection | null = null
  private channel: RTCDataChannel | null = null
  private remoteReady = false
  private candidates: RTCIceCandidateInit[] = []
  private pendingSignals: Signal['data'][] = []
  private peerTimer = 0
  private statsTimer = 0
  private statsChecks = 0
  private iceServers: RTCIceServer[] = []
  private retryTimer = 0
  private retryCount = 0
  private signals: Promise<void> = Promise.resolve()
  private savedFile: TransferView | null = null
  private lastRenewal = 0
  // ICE restart tracking
  private iceRestartCount = 0
  private iceRestartTimer = 0
  // Network change detection
  private networkChangeHandler: (() => void) | null = null
  private pairingPending = false
  private fileOfferPending = false
  constructor(hooks: LinkHooks) {
    this.hooks = hooks
  }
  private beginPairing() {
    if (this.pairingPending) return
    this.pairingPending = true
    this.hooks.onAnalytics?.('pairing_started')
  }
  private finishFileOffer(result: 'transfer_success' | 'transfer_failed') {
    if (!this.fileOfferPending) return
    this.fileOfferPending = false
    this.hooks.onAnalytics?.(result)
  }
  start() {
    if (this.started) return
    this.started = true
    window.addEventListener('pagehide', this.pageHide)
    window.addEventListener('pageshow', this.wake)
    window.addEventListener('online', this.wake)
    window.addEventListener('offline', this.goOffline)
    window.addEventListener('hashchange', this.onHashChange)
    document.addEventListener('visibilitychange', this.wake)
    // Detect network changes (Wi-Fi ↔ mobile data, network switch)
    this.networkChangeHandler = () => this.onNetworkChange()
    if ('connection' in navigator) {
      (navigator as Navigator & { connection: EventTarget }).connection
        .addEventListener('change', this.networkChangeHandler)
    }
    this.auth = readAuth()
    if (!this.applyHashInvite()) return
    if (!navigator.onLine) {
      this.goOffline()
      return
    }
    if (this.auth) {
      this.update({ status: 'connecting', active: false, issue: null })
      this.connect()
    }
  }
  private onHashChange = () => {
    const invite = new URLSearchParams(location.hash.slice(1)).get('join')
    if (!invite || this.view.paired || this.view.transferring) return
    if (this.auth) this.leave()
    if (!this.applyHashInvite()) return
    if (this.auth && navigator.onLine) {
      this.update({ status: 'connecting', active: false, issue: null })
      this.connect()
    }
  }
  private applyHashInvite(): boolean {
    const invite = new URLSearchParams(location.hash.slice(1)).get('join')
    if (!invite) return true
    const match = /^([\w-]{16})\.([\w-]{32})$/.exec(invite)
    if (!match) {
      this.beginPairing()
      this.fail(
        'This QR link or URL fragment is malformed. Scan a fresh code or enter the 6-character code.',
        {
          kind: 'invalid-link',
          title: 'Invalid pairing URL',
          detail: 'The pairing URL is incomplete or corrupted. Scan a fresh QR code from the other screen.',
        },
      )
      return false
    }
    if (!this.auth || !('id' in this.auth) || this.auth.id !== match[1]) {
      this.auth = {
        type: 'join',
        id: match[1],
        invite: match[2],
        key: randomKey(),
      }
      this.beginPairing()
    }
    saveAuth(this.auth)
    return true
  }
  pair(): Promise<string> {
    if (this.view.inviteUrl && this.view.status === 'waiting') return Promise.resolve(this.view.inviteUrl)
    if (this.pairing) return this.pairing
    if (this.auth && this.view.status !== 'error')
      return Promise.reject(
        new Error(
          this.view.paired
            ? 'These devices are already paired.'
            : 'The session is reconnecting.',
        ),
      )
    this.auth = { type: 'create', key: randomKey(), edge: this.view.edge }
    this.beginPairing()
    saveAuth(this.auth)
    this.pairing = new Promise((resolve, reject) => {
      this.settle = { resolve, reject }
    })
    this.update({ status: 'connecting', issue: null })
    this.connect()
    return this.pairing
  }
  async renewPairing(): Promise<void> {
    if (
      this.view.self === 'host' &&
      !this.view.paired &&
      !this.view.confirmation &&
      this.signalingReady
    ) {
      this.beginPairing()
      this.send({ type: 'renew' })
      return
    }
    if (this.auth && this.view.status !== 'paired') this.leave()
    await this.pair()
  }
  dismissIssue() {
    if (this.view.status === 'error') {
      this.update({ status: 'solo', active: !this.stagedEntries.length ? true : this.view.active, issue: null })
    } else {
      this.update({ issue: null })
    }
  }
  /** Join a session using a 6-character manual pairing code. */
  joinWithCode(code: string): void {
    if (this.view.paired || this.view.transferring) {
      this.hooks.onError('End the current device link before joining another session.')
      return
    }
    const normalized = code.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, '')
    if (normalized.length !== 6) {
      this.hooks.onError('Enter a 6-character pairing code from the other device.')
      return
    }
    if (this.auth) this.leave()
    this.auth = { type: 'join-code', code: normalized, key: randomKey() }
    this.beginPairing()
    saveAuth(this.auth)
    this.update({ status: 'connecting', issue: null })
    this.connect()
  }
  private maxFileLimit() {
    return Math.min(
      MAX_FILE_BYTES,
      Number.isFinite(runtime?.maxFileBytes)
        ? Math.max(1, Number(runtime?.maxFileBytes))
        : MAX_FILE_BYTES,
    )
  }
  private maxBatchLimit() {
    return Math.min(
      500 * 1024 * 1024,
      Number.isFinite(runtime?.maxBatchBytes)
        ? Math.max(this.maxFileLimit(), Number(runtime?.maxBatchBytes))
        : MAX_BATCH_BYTES,
    )
  }
  async stage(file: File): Promise<'ready' | 'queued' | 'superseded'> {
    return this.stageFiles([file], 'append')
  }
  async stageFiles(
    input: File[] | FileList,
    mode: 'replace' | 'append' = 'append',
  ): Promise<'ready' | 'queued' | 'superseded'> {
    const incoming = Array.from(input)
    if (!incoming.length) return 'superseded'
    const maxFile = this.maxFileLimit()
    const maxBatch = this.maxBatchLimit()
    for (const file of incoming) {
      if (!file.name || file.size < 0)
        throw Error('One of the selected files could not be read.')
      if (file.size > maxFile)
        throw Error(
          `BREACH accepts files up to ${Math.round(maxFile / 1024 / 1024)} MB per file (${file.name}).`,
        )
    }
    const queued = !this.view.active && !!this.view.self
    if (!this.view.active && !queued)
      throw Error(
        'The other device holds the entity. Request it from Device link, or choose files to queue.',
      )
    if (this.view.transferring && !queued)
      throw Error(
        'Finish or cancel the active transfer before replacing the entity.',
      )
    const baseEntries = mode === 'append'
      ? (queued
          ? [...this.queuedEntries]
          : this.stagedEntries.length
            ? [...this.stagedEntries]
            : [...this.queuedEntries])
      : []
    if (baseEntries.length + incoming.length > MAX_BATCH_FILES)
      throw Error(`You can throw up to ${MAX_BATCH_FILES} files at a time.`)
    const combinedSize =
      baseEntries.reduce((s, e) => s + e.descriptor.size, 0) +
      incoming.reduce((s, f) => s + f.size, 0)
    if (combinedSize > maxBatch)
      throw Error(
        `Combined batch size exceeds ${Math.round(maxBatch / 1024 / 1024)} MB.`,
      )

    const revision = ++this.queueRevision
    if (queued) {
      if (this.view.file.phase === 'hashing') this.restorePayloadView()
      const added: FileEntry[] = []
      for (const file of incoming) {
        const digest = await sha256(file)
        if (revision !== this.queueRevision) return 'superseded'
        added.push({ file, descriptor: describe(file, digest) })
      }
      this.queuedEntries = [...baseEntries, ...added]
      this.syncQueuedView()
      return 'queued'
    }

    if (this.view.file.phase === 'hashing') this.restorePayloadView()
    const previousPayload = this.view.payload
    this.queuedEntries = []
    this.transferId = null
    this.update({ queuedFiles: [], queuedFileName: null })
    const totalBytes = Math.max(1, incoming.reduce((s, f) => s + f.size, 0))
    let hashedBefore = 0
    this.updateFile({
      phase: 'hashing',
      direction: 'send',
      file: incoming[0] ? describe(incoming[0], '0'.repeat(64)) : previousPayload,
      batch: baseEntries.length ? describeBatch(baseEntries.map(e => e.descriptor)) : null,
      batchIndex: 0,
      progress: 0,
      received: 0,
      fileProgress: 0,
      fileReceived: 0,
      speed: 0,
      eta: null,
      error: null,
    })
    try {
      const added: FileEntry[] = []
      for (const file of incoming) {
        const digest = await sha256(file, (p) => {
          if (revision === this.queueRevision) {
            const overall = (hashedBefore + p * file.size) / totalBytes
            this.updateFile({ progress: overall * 0.12, fileProgress: p })
          }
        })
        if (revision !== this.queueRevision) return 'superseded'
        hashedBefore += file.size
        added.push({ file, descriptor: describe(file, digest) })
      }
      const nextEntries = [...baseEntries, ...added]
      // Ownership might have moved while hashing was in flight.
      if (!this.view.active && this.view.self) {
        this.queuedEntries = nextEntries
        this.syncQueuedView()
        this.restorePayloadView()
        return 'queued'
      }
      this.applyStagedEntries(nextEntries)
      return 'ready'
    } catch (error) {
      if (revision === this.queueRevision) this.restorePayloadView()
      throw error
    }
  }
  private syncQueuedView() {
    const descriptors = this.queuedEntries.map((e) => e.descriptor)
    const label =
      descriptors.length === 0
        ? null
        : descriptors.length === 1
          ? descriptors[0].name
          : `${descriptors.length} files`
    this.update({ queuedFiles: descriptors, queuedFileName: label })
  }
  private applyStagedEntries(entries: FileEntry[]) {
    this.stagedEntries = entries
    if (!entries.length) {
      this.update({ payload: null, stagedFiles: [] })
      this.restorePayloadView()
      return
    }
    const descriptors = entries.map((e) => e.descriptor)
    const batch = describeBatch(descriptors)
    this.updateFile({
      phase: 'ready',
      direction: 'send',
      file: descriptors[0],
      batch,
      batchIndex: 0,
      progress: 0,
      received: 0,
      fileProgress: 0,
      fileReceived: 0,
      speed: 0,
      eta: null,
      error: null,
    })
    this.update({ payload: descriptors[0], stagedFiles: descriptors })
  }
  removeStagedFile(id: string) {
    if (this.view.transferring) return
    const qIdx = this.queuedEntries.findIndex((e) => e.descriptor.id === id)
    if (qIdx !== -1) {
      this.queuedEntries.splice(qIdx, 1)
      this.syncQueuedView()
      return
    }
    const sIdx = this.stagedEntries.findIndex((e) => e.descriptor.id === id)
    if (sIdx !== -1) {
      const next = this.stagedEntries.filter((e) => e.descriptor.id !== id)
      this.applyStagedEntries(next)
    }
  }
  private restorePayloadView() {
    const descriptors = this.stagedEntries.map((e) => e.descriptor)
    const file =
      descriptors.length
        ? {
            ...this.view.file,
            phase: 'ready' as const,
            direction: 'send' as const,
            file: descriptors[0],
            batch: describeBatch(descriptors),
            batchIndex: 0,
            progress: 0,
            received: 0,
            fileProgress: 0,
            fileReceived: 0,
            speed: 0,
            eta: null,
            error: null,
          }
        : this.view.receivedFile
          ? {
              ...emptyTransfer(),
              phase: 'complete' as const,
              direction: 'receive' as const,
              file: this.view.receivedFile,
              batch: this.view.receivedFiles.length
                ? describeBatch(this.view.receivedFiles)
                : null,
              connection: this.view.file.connection,
            }
          : emptyTransfer()
    this.update({
      file,
      transferring: false,
      payload: descriptors[0] || null,
      stagedFiles: descriptors,
    })
  }
  clearFile() {
    if (this.view.transferring) return
    this.queueRevision++
    this.queuedEntries = []
    this.stagedEntries = []
    this.transferId = null
    this.update({
      queuedFiles: [],
      queuedFileName: null,
      payload: null,
      stagedFiles: [],
    })
    this.restorePayloadView()
  }
  publish(state: EntityState) {
    this.latest = state
    const now = performance.now()
    if (
      !this.view.active ||
      !this.view.self ||
      this.view.transferring ||
      now - this.lastPublish < 80 ||
      (this.ws?.bufferedAmount ?? 1e5) > 8192
    )
      return
    this.lastPublish = now
    this.send({ type: 'state', epoch: this.epoch, state })
  }
  offerFile(state: EntityState) {
    const queuedReady = !!(this.queuedEntries.length && this.view.active)
    const entries = queuedReady ? this.queuedEntries : this.stagedEntries
    if (
      !this.view.active ||
      !this.view.paired ||
      this.view.transferring ||
      !(this.view.file.phase === 'ready' || queuedReady) ||
      !entries.length
    )
      return false
    if (!this.transferReady) {
      const msg =
        this.view.file.connection === 'unavailable'
          ? "The transfer channel is unavailable. Check both devices' network connection, then retry from Device link."
          : 'The private transfer channel is still opening. Keep both screens awake, then try again.'
      this.update({
        issue: {
          kind: 'channel-unavailable',
          title: 'Transfer channel unavailable',
          detail: msg,
        },
      })
      this.hooks.onError(msg)
      return false
    }
    const descriptors = entries.map((e) => e.descriptor)
    const batch = describeBatch(descriptors)
    const tx = randomKey()
    if (
      !this.send({
        type: 'file-offer',
        epoch: this.epoch,
        state,
        tx,
        file: descriptors[0],
        files: descriptors,
      })
    )
      return false
    if (queuedReady) {
      this.queuedEntries = []
      this.queueRevision++
      this.stagedEntries = entries
      this.update({
        payload: descriptors[0],
        stagedFiles: descriptors,
        queuedFiles: [],
        queuedFileName: null,
      })
    }
    this.transferId = tx
    this.fileOfferPending = true
    this.hooks.onAnalytics?.('transfer_started')
    this.activeBatchFiles = descriptors
    this.batchIndex = 0
    this.outgoing = true
    this.armTimeout()
    this.update({ active: false, transferring: true, queuedFiles: [], queuedFileName: null })
    this.updateFile({
      phase: 'awaiting',
      direction: 'send',
      file: descriptors[0],
      batch,
      batchIndex: 0,
      progress: 0,
      received: 0,
      fileProgress: 0,
      fileReceived: 0,
      speed: 0,
      eta: null,
      error: null,
    })
    return true
  }
  offerEntity(state: EntityState) {
    const queued = !!(this.queuedEntries.length && this.view.active)
    const hasFile =
      queued ||
      (this.view.file.phase === 'ready' &&
        this.stagedEntries.length > 0 &&
        !!this.view.payload)
    if (hasFile) return this.offerFile(state)
    if (!this.view.active || !this.view.paired || this.view.transferring) return false
    if (!this.signalingReady) {
      this.hooks.onError('The signaling link is reconnecting. Wait for the device link to return, then try again.')
      return false
    }
    const tx = randomKey()
    if (!this.send({ type: 'entity-offer', epoch: this.epoch, state, tx })) return false
    this.entityTx = tx
    this.update({
      active: false,
      transferring: true,
      entityPending: 'offer',
      entitySending: true,
    })
    return true
  }
  requestEntity() {
    if (
      !this.view.paired ||
      this.view.active ||
      this.view.transferring ||
      this.view.entityPending ||
      this.view.entityRequesting
    )
      return false
    if (!this.signalingReady) {
      this.hooks.onError('The signaling link is reconnecting. Wait for the device link to return, then try again.')
      return false
    }
    const tx = randomKey()
    if (!this.send({ type: 'entity-request', epoch: this.epoch, tx })) return false
    this.entityTx = tx
    this.update({ entityRequesting: true })
    return true
  }
  respondEntityOffer(tx: string, accepted: boolean) {
    if (
      !this.view.paired ||
      this.view.entityPending !== 'offer' ||
      this.view.active ||
      tx !== this.entityTx
    )
      return false
    if (!this.send({ type: 'entity-offer-response', epoch: this.epoch, tx, accepted }))
      return false
    this.entityTx = null
    return true
  }
  respondEntityRequest(tx: string, accepted: boolean) {
    if (
      !this.view.paired ||
      this.view.entityPending !== 'request' ||
      this.view.active ||
      tx !== this.entityTx
    )
      return false
    if (!this.send({ type: 'entity-request-response', epoch: this.epoch, tx, accepted }))
      return false
    this.entityTx = null
    return true
  }
  cancelEntityRequest() {
    if (!this.view.entityRequesting || !this.entityTx) return false
    const sent = this.send({ type: 'entity-cancel', epoch: this.epoch, tx: this.entityTx })
    if (sent) {
      this.entityTx = null
      this.update({ entityRequesting: false })
    }
    return sent
  }
  cancelEntityOffer() {
    if (!this.view.entitySending || !this.entityTx) return false
    return this.send({ type: 'entity-cancel', epoch: this.epoch, tx: this.entityTx })
  }
  acceptIncoming() {
    const files = this.activeBatchFiles.length
      ? this.activeBatchFiles
      : this.view.file.file
        ? [this.view.file.file]
        : []
    if (
      !this.transferId ||
      !files.length ||
      this.view.file.direction !== 'receive' ||
      this.view.file.phase !== 'awaiting'
    )
      return false
    if (this.channel?.readyState !== 'open') {
      const msg = 'The private transfer channel is not ready yet. Keep both devices linked and try again.'
      this.update({
        issue: {
          kind: 'channel-unavailable',
          title: 'Transfer channel unavailable',
          detail: msg,
        },
      })
      this.hooks.onError(msg)
      return false
    }
    const batch = describeBatch(files)
    const batchKey = files.map((f) => f.sha256).join('|')
    const cp =
      this.partialCheckpoint?.batchKey === batchKey &&
      this.partialCheckpoint.currentIndex < files.length
        ? this.partialCheckpoint
        : null
    if (cp) {
      this.partialReceivedFiles = [...cp.completedFiles]
      this.batchIndex = cp.currentIndex
      this.resumeAtIndex = cp.currentIndex
      this.receivedChunks = [...cp.currentChunks]
      this.receivedBytes = cp.currentBytes
      this.expectedSequence = cp.currentSequence
      this.completedBatchBytes = files
        .slice(0, cp.currentIndex)
        .reduce((s, f) => s + f.size, 0)
      this.sessionResumeBytes = this.completedBatchBytes + cp.currentBytes
    } else {
      this.partialCheckpoint = null
      this.partialReceivedFiles = []
      this.batchIndex = 0
      this.resumeAtIndex = -1
      this.receivedChunks = []
      this.receivedBytes = 0
      this.expectedSequence = 0
      this.completedBatchBytes = 0
      this.sessionResumeBytes = 0
    }
    this.streamFileIndex = -1
    this.lastAck = 0
    this.startedAt = performance.now()
    const totalReceived = this.completedBatchBytes + this.receivedBytes
    const activeFile = files[this.batchIndex]
    this.update({ payload: null, resumeCandidate: null })
    this.updateFile({
      phase: 'receiving',
      file: activeFile,
      batch,
      batchIndex: this.batchIndex,
      progress: totalReceived / Math.max(1, batch.totalSize),
      received: totalReceived,
      fileProgress: this.receivedBytes / Math.max(1, activeFile.size),
      fileReceived: this.receivedBytes,
      speed: 0,
      eta: null,
      error: null,
    })
    this.armTimeout()
    if (
      !this.send({
        type: 'file-accept',
        epoch: this.epoch,
        tx: this.transferId,
        ...(cp
          ? {
              resumeFileIndex: cp.currentIndex,
              resumeBytes: cp.currentBytes,
              resumeSequence: cp.currentSequence,
            }
          : {}),
      })
    ) {
      this.cancelTransfer('The session disconnected before acceptance.')
      return false
    }
    return true
  }
  rejectIncoming() {
    this.partialCheckpoint = null
    this.update({ resumeCandidate: null })
    this.cancelTransfer('The receiver declined this file.')
  }
  cancelTransfer(message = 'Transfer cancelled.', preserveResume = false) {
    const tx = this.transferId
    if (!tx) return
    this.finishFileOffer('transfer_failed')
    this.streamTx = null
    this.streamFileIndex = -1
    this.resumeAtIndex = -1
    this.stopTimeout()
    this.pumping = false
    this.verifiedResolver?.(false)
    this.verifiedResolver = null
    if (tx)
      this.send({
        type: 'file-cancel',
        epoch: this.epoch,
        tx,
        message: message.slice(0, 180),
      })
    if (this.view.file.direction === 'receive') {
      if (
        preserveResume &&
        this.activeBatchFiles.length &&
        (this.receivedBytes > 0 || this.partialReceivedFiles.some(Boolean))
      ) {
        const completed = this.partialReceivedFiles.filter((f): f is File => !!f)
        this.partialCheckpoint = {
          batchKey: this.activeBatchFiles.map((f) => f.sha256).join('|'),
          completedFiles: completed,
          currentIndex: this.batchIndex,
          currentChunks: [...this.receivedChunks],
          currentBytes: this.receivedBytes,
          currentSequence: this.expectedSequence,
        }
      } else if (!preserveResume) {
        this.partialCheckpoint = null
      }
      this.receivedChunks = []
      this.receivedBytes = 0
      this.partialReceivedFiles = []
    }
    this.outgoing = false
    this.transferId = null
    const descriptors = this.stagedEntries.map((e) => e.descriptor)
    const staged =
      descriptors.length > 0 && this.view.file.direction === 'send'
    this.update({
      active: !!staged && this.view.paired,
      transferring: false,
      resumeCandidate: null,
    })
    this.updateFile(
      staged
        ? {
            phase: 'ready',
            direction: 'send',
            file: descriptors[0],
            batch: describeBatch(descriptors),
            batchIndex: 0,
            progress: 0,
            received: 0,
            fileProgress: 0,
            fileReceived: 0,
            speed: 0,
            eta: null,
            error: message,
          }
        : {
            ...(this.savedFile || {
              ...emptyTransfer(),
              phase: 'cancelled' as const,
            }),
            connection: this.view.file.connection,
            error: message,
          },
    )
  }
  downloadReceived(index = 0) {
    const file = this.receivedFileList[index]
    if (!file) return
    const url = URL.createObjectURL(file),
      link = document.createElement('a')
    link.href = url
    link.download = file.name
    link.rel = 'noopener'
    link.click()
    this.hooks.onAnalytics?.('download_completed')
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  async downloadAllReceived() {
    for (let i = 0; i < this.receivedFileList.length; i++) {
      this.downloadReceived(i)
      if (i + 1 < this.receivedFileList.length) await wait(200)
    }
  }
  previewReceived(index = 0) {
    const file = this.receivedFileList[index]
    if (!file) return
    if (!this.canPreviewIndex(index)) {
      this.hooks.onError(
        'Preview is available for supported raster images only. Download this file instead.',
      )
      return
    }
    const url = URL.createObjectURL(file),
      preview = window.open(url, '_blank', 'noopener,noreferrer')
    if (!preview)
      this.hooks.onError(
        'Your browser blocked the preview window. Use Download instead.',
      )
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  async shareReceived(index?: number) {
    const files =
      index == null
        ? this.receivedFileList
        : this.receivedFileList[index]
          ? [this.receivedFileList[index]]
          : []
    if (!files.length || !navigator.share) return
    try {
      await navigator.share({
        files,
        title: files.length === 1 ? files[0].name : `${files.length} files from BREACH`,
      })
    } catch {}
  }
  canPreviewIndex(index: number) {
    const file = this.view.receivedFiles[index]
    return !!this.receivedFileList[index] && !!file && canPreview(file.type, file.name)
  }
  canShareIndex(index?: number) {
    const files =
      index == null
        ? this.receivedFileList
        : this.receivedFileList[index]
          ? [this.receivedFileList[index]]
          : []
    return (
      files.length > 0 &&
      !!navigator.share &&
      (!navigator.canShare || navigator.canShare({ files }))
    )
  }
  get canShare() {
    return this.canShareIndex()
  }
  get canPreview() {
    return this.canPreviewIndex(0)
  }
  get transferReady() {
    return (
      this.remoteReady &&
      this.channel?.readyState === 'open' &&
      this.ws?.readyState === WebSocket.OPEN
    )
  }
  get signalingReady() {
    return this.ws?.readyState === WebSocket.OPEN
  }
  get hasOutboundFile() {
    return (
      this.view.active &&
      (this.queuedEntries.length > 0 ||
        (this.stagedEntries.length > 0 &&
          ['hashing', 'ready'].includes(this.view.file.phase)))
    )
  }
  get canSendEntity() {
    return this.signalingReady
  }
  confirmPeer() {
    if (this.view.confirmation)
      this.send({ type: 'confirm-peer', code: this.view.confirmation })
  }
  setEdge(edge: Edge) {
    if (!this.auth) this.update({ edge })
    else this.send({ type: 'edge', edge })
  }
  retryPeer(manual = true) {
    if (!this.view.paired || !this.view.self || this.view.transferring) return
    clearTimeout(this.retryTimer)
    this.retryTimer = 0
    if (manual) this.retryCount = 0
    if (!this.send({ type: 'signal', data: { restart: true } })) {
      this.hooks.onError(
        'The relay is reconnecting. Wait for the device link to return, then retry.',
      )
      return
    }
    this.closePeer()
    this.iceRestartCount = 0
    if (this.view.self === 'host') this.ensurePeer()
  }
  leave() {
    const descriptors = this.stagedEntries.map((e) => e.descriptor)
    const original =
      descriptors.length > 0 &&
      (this.view.file.direction === 'send' ||
      this.view.file.phase === 'complete'
        ? this.view.file
        : this.savedFile)
        ? (this.view.file.direction === 'send' ||
          this.view.file.phase === 'complete'
            ? this.view.file
            : this.savedFile)
        : null
    const received = this.view.receivedFile
    const receivedFiles = this.view.receivedFiles
    this.send({ type: 'leave' })
    this.reset()
    this.view = { ...initial(), receivedFile: received, receivedFiles }
    if (original?.file && descriptors.length) {
      this.view.file = {
        ...original,
        phase: this.receivedFileList[0] === this.stagedEntries[0]?.file ? 'complete' : 'ready',
        batch: describeBatch(descriptors),
        batchIndex: 0,
        connection: 'unavailable',
        error: null,
      }
      this.view.payload = descriptors[0]
      this.view.stagedFiles = descriptors
    }
    this.hooks.onChange(this.view)
  }
  destroy() {
    this.stopped = true
    this.close()
    this.closePeer()
    clearTimeout(this.iceRestartTimer)
    this.iceRestartTimer = 0
    clearTimeout(this.statsTimer)
    this.statsTimer = 0
    window.removeEventListener('pagehide', this.pageHide)
    window.removeEventListener('pageshow', this.wake)
    window.removeEventListener('online', this.wake)
    window.removeEventListener('offline', this.goOffline)
    window.removeEventListener('hashchange', this.onHashChange)
    document.removeEventListener('visibilitychange', this.wake)
    if (this.networkChangeHandler && 'connection' in navigator) {
      (navigator as Navigator & { connection: EventTarget }).connection
        .removeEventListener('change', this.networkChangeHandler)
    }
  }
  private update(patch: Partial<LinkView>) {
    this.view = { ...this.view, ...patch }
    this.hooks.onChange(this.view)
  }
  private updateFile(patch: Partial<TransferView>) {
    const file = { ...this.view.file, ...patch }
    this.update({
      file,
      transferring:
        this.view.transferring ||
        ['awaiting', 'sending', 'receiving', 'verifying'].includes(file.phase),
    })
  }
  private pageHide = () => {
    if (this.view.transferring)
      this.cancelTransfer('Screen suspended. Throw again after reconnecting.')
    this.down = true
    this.close()
    this.closePeer()
    if (this.auth)
      this.update({
        status: 'reconnecting',
        inviteUrl: null,
        pairingCode: null,
        active: false,
        paired: false,
        transferring: false,
      })
  }
  private goOffline = () => {
    if (this.stopped) return
    this.update({
      inviteUrl: null,
      pairingCode: null,
      issue: {
        kind: 'website-unreachable',
        title: 'Internet connection offline',
        detail: 'Reconnect to Wi-Fi or mobile data. BREACH cannot reach signaling or relay servers while offline.',
      },
    })
  }
  private wake = () => {
    if (document.visibilityState === 'hidden' || this.stopped) return
    this.down = false
    if (this.view.issue?.kind === 'website-unreachable' && navigator.onLine) {
      this.close()
      this.update({ issue: null })
    }
    if (
      this.ws &&
      (this.ws.readyState !== WebSocket.OPEN || Date.now() - this.lastBeat > 7800)
    ) {
      this.close()
      clearTimeout(this.timer)
      this.update({
        status: 'reconnecting',
        inviteUrl: null,
        pairingCode: null,
        active: false,
        paired: false,
        transferring: false,
      })
      this.connect()
    } else if (!this.ws && this.auth) {
      clearTimeout(this.timer)
      this.connect()
    }
  }
  /** Handle network interface changes (e.g. Wi-Fi ↔ mobile data). */
  private onNetworkChange() {
    if (this.stopped || !this.view.paired || !this.pc) return
    // Trigger an ICE restart to re-negotiate through the new network
    this.scheduleIceRestart()
  }
  /** Schedule an ICE restart with backoff. Max 5 restarts before giving up. */
  private scheduleIceRestart() {
    if (this.iceRestartTimer || this.iceRestartCount >= 5 || !this.view.paired || !this.view.self) return
    const delay = Math.min(8000, 500 * 2 ** this.iceRestartCount)
    this.iceRestartTimer = window.setTimeout(() => {
      this.iceRestartTimer = 0
      if (!this.view.paired || !this.pc) return
      this.iceRestartCount++
      void this.performIceRestart()
    }, delay)
  }
  /** Perform an ICE restart on the existing peer connection without tearing down open channels. */
  private async performIceRestart() {
    const pc = this.pc
    if (!pc || this.view.self !== 'host') {
      // Guest asks host to initiate a non-destructive ICE restart offer
      this.send({ type: 'signal', data: { iceRestart: true } })
      return
    }
    try {
      try {
        pc.setConfiguration({
          iceServers: this.iceServers.length ? this.iceServers : FREE_STUN,
        })
      } catch {}
      const offer = await pc.createOffer({ iceRestart: true })
      await pc.setLocalDescription(offer)
      if (pc === this.pc && pc.localDescription) {
        this.send({
          type: 'signal',
          data: { description: pc.localDescription.toJSON() },
        })
      }
    } catch {
      if (!this.view.transferring) {
        this.closePeer()
        this.ensurePeer()
      }
    }
  }
  restartIce() {
    if (!this.view.paired || !this.pc) return
    this.iceRestartCount = 0
    clearTimeout(this.iceRestartTimer)
    this.iceRestartTimer = 0
    void this.performIceRestart()
  }
  private close() {
    clearTimeout(this.timer)
    clearInterval(this.heartbeat)
    const ws = this.ws
    this.ws = null
    ws?.close()
  }
  private reset(message = 'Pairing closed.') {
    this.pairingPending = false
    this.finishFileOffer('transfer_failed')
    clearTimeout(this.retryTimer)
    this.retryTimer = 0
    this.retryCount = 0
    clearTimeout(this.iceRestartTimer)
    this.iceRestartTimer = 0
    this.iceRestartCount = 0
    clearTimeout(this.statsTimer)
    this.statsTimer = 0
    this.statsChecks = 0
    this.auth = null
    this.queueRevision++
    this.queuedEntries = []
    this.partialCheckpoint = null
    this.verifiedResolver?.(false)
    this.verifiedResolver = null
    this.entityTx = null
    this.outgoing = false
    this.stopTimeout()
    this.pumping = false
    saveAuth(null)
    this.close()
    this.closePeer()
    this.settle?.reject(new Error(message))
    this.settle = null
    this.pairing = null
    this.attempts = 0
    if (location.hash.startsWith('#join='))
      history.replaceState(null, '', location.pathname + location.search)
  }
  private fail(message: string, issue?: LinkIssue) {
    if (this.pairingPending) this.hooks.onAnalytics?.('pairing_failed')
    const received = this.view.receivedFile
    const receivedFiles = this.view.receivedFiles
    const retained =
      this.stagedEntries.length > 0
        ? (this.view.file.direction === 'send' ||
          this.view.file.phase === 'complete'
            ? this.view.file
            : this.savedFile)
        : null
    const descriptors = this.stagedEntries.map(e => e.descriptor)
    this.reset(message)
    const classified: LinkIssue = issue || {
      kind: 'signaling-unavailable',
      title: 'Session link error',
      detail: message,
    }
    this.view = { ...initial(), status: 'error', issue: classified, receivedFile: received, receivedFiles }
    if (retained?.file && descriptors.length) {
      this.view.file = {
        ...retained,
        phase: 'ready',
        direction: 'send',
        batch: describeBatch(descriptors),
        batchIndex: 0,
        progress: 0,
        fileProgress: 0,
        fileReceived: 0,
        connection: 'unavailable',
        error: message,
      }
      this.view.payload = descriptors[0]
      this.view.stagedFiles = descriptors
    }
    this.hooks.onChange(this.view)
    this.hooks.onError(message)
  }
  private send(data: object) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(data))
    return true
  }
  private armTimeout() {
    this.stopTimeout()
    this.transferTimer = window.setTimeout(
      () =>
        this.cancelTransfer(
          'The transfer timed out. Keep both screens awake and retry.',
        ),
      150_000,
    )
  }
  private stopTimeout() {
    clearTimeout(this.transferTimer)
    this.transferTimer = 0
  }
  private transport(connection: TransferView['connection']) {
    if (this.view.file.connection !== connection)
      this.updateFile({ connection })
  }
  private connectionLost(message: string) {
    this.transport('unavailable')
    if (
      ['awaiting', 'sending', 'receiving', 'verifying'].includes(
        this.view.file.phase,
      )
    )
      this.cancelTransfer(message, true)
    if (
      this.view.self === 'host' &&
      this.view.paired &&
      this.retryCount < 3 &&
      !this.retryTimer
    ) {
      this.retryTimer = window.setTimeout(() => {
        this.retryTimer = 0
        this.retryPeer(false)
      }, 1500 * ++this.retryCount)
    }
  }
  private ensurePeer() {
    if (this.pc?.connectionState === 'closed') this.closePeer()
    if (
      !this.view.paired ||
      !this.auth ||
      !this.view.self ||
      this.pc ||
      !('RTCPeerConnection' in window)
    ) {
      if (!('RTCPeerConnection' in window)) this.transport('unavailable')
      return
    }
    try {
      // Build ICE server list: server-provided > free STUN fallback
      const iceServers = this.iceServers.length ? this.iceServers : FREE_STUN
      const pc = (this.pc = new RTCPeerConnection({
        iceServers,
        iceCandidatePoolSize: 1,
        // Enable ICE candidate trickling for faster connectivity
        bundlePolicy: 'max-bundle',
        rtcpMuxPolicy: 'require',
      }))
      this.transport('connecting')
      this.peerTimer = window.setTimeout(() => {
        if (this.pc === pc && !this.transferReady) {
          if (this.iceRestartCount < 2) {
            this.scheduleIceRestart()
          } else {
            this.connectionLost('ICE could not establish a route.')
            const hasTurn = this.view.turnConfigured || this.iceServers.some(s => String(s.urls).includes('turn'))
            const detail = hasTurn
              ? 'Peer-to-peer and TURN relay negotiation timed out behind strict firewalls. Tap Restart ICE or Retry private channel.'
              : 'Peer-to-peer ICE failed and no TURN relay is configured. Configure TURN_URLS + TURN_SECRET for restrictive NAT/cellular networks.'
            this.update({
              issue: {
                kind: 'webrtc-failed',
                title: 'WebRTC negotiation failed',
                detail,
              },
            })
            this.hooks.onError(detail)
          }
        }
      }, 25_000)
      pc.onicecandidate = (event) => {
        if (event.candidate)
          this.send({
            type: 'signal',
            data: { candidate: event.candidate.toJSON() },
          })
      }
      pc.onicecandidateerror = (event) => {
        const ev = event as RTCPeerConnectionIceErrorEvent
        if (ev.errorCode === 701) {
          // Non-fatal STUN/TURN candidate probe failure
        }
      }
      pc.oniceconnectionstatechange = () => {
        if (this.pc !== pc) return
        const state = pc.iceConnectionState
        if (state === 'disconnected') {
          this.transport('connecting')
          this.scheduleIceRestart()
        } else if (state === 'failed') {
          if (this.iceRestartCount < 5) {
            this.transport('connecting')
            this.scheduleIceRestart()
          } else {
            this.connectionLost('The network path failed after multiple retry attempts.')
            this.closePeer()
          }
        } else if (state === 'connected' || state === 'completed') {
          this.iceRestartCount = 0
          clearTimeout(this.iceRestartTimer)
          this.iceRestartTimer = 0
          void this.inspectTransport()
        }
      }
      pc.onconnectionstatechange = () => {
        if (this.pc !== pc) return
        const state = pc.connectionState
        if (state === 'failed' || state === 'closed') {
          this.connectionLost(
            'The private transfer channel closed. Retry the private channel from Device link.',
          )
          this.closePeer()
        } else if (state === 'connecting' || state === 'new')
          this.transport('connecting')
        else if (state === 'connected') void this.inspectTransport()
      }
      pc.ondatachannel = (event) => {
        if (event.channel.label === 'breach-file-v1')
          this.bindChannel(event.channel)
      }
      if (this.view.self === 'host') {
        this.bindChannel(
          pc.createDataChannel('breach-file-v1', { ordered: true }),
        )
        void this.createOffer()
      }
      this.flushSignals()
    } catch {
      this.transport('unavailable')
      this.hooks.onError(
        'WebRTC is unavailable in this browser. Try a current Chrome, Safari, Edge, or Firefox.',
      )
    }
  }
  private closePeer() {
    clearTimeout(this.peerTimer)
    this.peerTimer = 0
    clearTimeout(this.statsTimer)
    this.statsTimer = 0
    this.statsChecks = 0
    const channel = this.channel,
      pc = this.pc
    this.channel = null
    this.remoteReady = false
    this.pc = null
    this.candidates = []
    this.pendingSignals = []
    channel?.close()
    pc?.close()
    if (this.view.file.connection !== 'unavailable')
      this.transport('unavailable')
  }
  private bindChannel(channel: RTCDataChannel) {
    if (this.channel && this.channel !== channel) this.channel.close()
    this.channel = channel
    channel.binaryType = 'arraybuffer'
    channel.bufferedAmountLowThreshold = 512 * 1024
    channel.onopen = () => {
      if (channel !== this.channel) return
      channel.send('{"type":"ready","version":1}')
      this.retryCount = 0
      clearTimeout(this.retryTimer)
      this.retryTimer = 0
      clearTimeout(this.peerTimer)
      this.peerTimer = 0
      this.statsChecks = 0
      if (this.view.issue && ['webrtc-failed', 'channel-unavailable'].includes(this.view.issue.kind)) {
        this.update({ issue: null })
      }
      this.transport('unknown')
      void this.inspectTransport()
    }
    channel.onclose = () => {
      if (!this.stopped && this.channel === channel) {
        if (this.view.paired) {
          this.update({
            issue: {
              kind: 'channel-unavailable',
              title: 'Transfer channel unavailable',
              detail: 'The WebRTC data channel closed. Tap Retry private channel to restore direct/TURN transport.',
            },
          })
        }
        this.connectionLost(
          'The private data channel closed. Retry the private channel from Device link.',
        )
      }
    }
    channel.onerror = () =>
      this.connectionLost(
        'The private data channel encountered an error. Retry the private channel from Device link.',
      )
    channel.onmessage = (event) => {
      if (this.channel === channel) this.receiveChannel(event.data)
    }
  }
  private async createOffer() {
    try {
      const pc = this.pc
      if (!pc) return
      await pc.setLocalDescription(await pc.createOffer())
      if (pc === this.pc && pc.localDescription)
        this.send({
          type: 'signal',
          data: { description: pc.localDescription.toJSON() },
        })
    } catch {
      this.connectionLost(
        'The private channel could not be negotiated. Check your network connection.',
      )
    }
  }
  private flushSignals() {
    const queued = this.pendingSignals.splice(0)
    for (const signal of queued) void this.receiveSignal(signal)
  }
  private async receiveSignal(data: Signal['data']) {
    if (
      !data ||
      (!data.description && !('candidate' in data) && data.restart !== true && data.iceRestart !== true)
    )
      return
    if (data.restart) {
      this.closePeer()
      if (this.view.self === 'host') this.ensurePeer()
      return
    }
    if (data.iceRestart) {
      if (this.view.self === 'host' && this.pc) void this.performIceRestart()
      return
    }
    if (!this.view.paired || !this.auth || !this.view.self) {
      this.pendingSignals.push(data)
      return
    }
    this.ensurePeer()
    const pc = this.pc
    if (!pc) return
    try {
      if (data.description) {
        if (data.description.type === 'offer' && pc.signalingState !== 'stable') {
          await pc.setLocalDescription({ type: 'rollback' })
        }
        await pc.setRemoteDescription(data.description)
        if (data.description.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer())
          if (pc === this.pc && pc.localDescription)
            this.send({
              type: 'signal',
              data: { description: pc.localDescription.toJSON() },
            })
        }
        for (const candidate of this.candidates.splice(0))
          await pc.addIceCandidate(candidate)
      } else if (data.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate)
        else this.candidates.push(data.candidate)
      }
    } catch {
      this.connectionLost(
        'The private channel could not be negotiated. Check your network connection.',
      )
    }
  }
  private async inspectTransport() {
    const pc = this.pc
    const iceReady = pc && (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed')
    if (!pc || !iceReady) return
    try {
      const stats = await pc.getStats()
      let relayed = false,
        found = false
      const inspectPair = (pair: Record<string, unknown> | undefined) => {
        if (!pair || pair.type !== 'candidate-pair') return
        found = true
        const local = stats.get(pair.localCandidateId as string) as
            { candidateType?: string } | undefined,
          remote = stats.get(pair.remoteCandidateId as string) as
            { candidateType?: string } | undefined
        relayed ||= local?.candidateType === 'relay' || remote?.candidateType === 'relay'
      }
      stats.forEach((report) => {
        if (report.type === 'transport' && (report as { selectedCandidatePairId?: string }).selectedCandidatePairId) {
          inspectPair(stats.get((report as { selectedCandidatePairId: string }).selectedCandidatePairId) as Record<string, unknown> | undefined)
        }
      })
      if (!found) {
        stats.forEach((report) => {
          if (
            report.type !== 'candidate-pair' ||
            report.state !== 'succeeded' ||
            (!report.nominated && !report.selected)
          )
            return
          inspectPair(report as Record<string, unknown>)
        })
      }
      if (pc === this.pc && this.transferReady && found) {
        clearTimeout(this.statsTimer)
        this.statsTimer = 0
        this.transport(relayed ? 'relayed' : 'direct')
        return
      }
    } catch {
      // A browser may withhold candidate stats even when its channel is open.
    }
    if (pc === this.pc && this.transferReady && this.view.file.connection === 'unknown' && this.statsChecks < 5 && !this.statsTimer) {
      const delay = 200 * 2 ** this.statsChecks++
      this.statsTimer = window.setTimeout(() => {
        this.statsTimer = 0
        void this.inspectTransport()
      }, delay)
    }
  }
  private awaitVerified() {
    this.verifiedResolver?.(false)
    return new Promise<boolean>((resolve) => {
      this.verifiedResolver = resolve
    })
  }
  private receiveChannel(data: unknown) {
    if (typeof data === 'string') {
      let message: {
        type?: string
        tx?: string
        fileIndex?: number
        received?: number
        bytes?: number
      }
      try {
        message = JSON.parse(data)
      } catch {
        return this.cancelTransfer('Malformed private transfer message.')
      }
      if (message?.type === 'ready') {
        this.remoteReady = true
        void this.inspectTransport()
        this.update({})
        return
      }
      if (!message || !this.transferId || message.tx !== this.transferId) return
      if (
        message.type === 'ack' &&
        this.view.file.direction === 'send' &&
        typeof message.received === 'number'
      )
        return this.confirm(message.received, message.fileIndex)
      if (message.type === 'start' && this.view.file.phase === 'receiving') {
        const idx = typeof message.fileIndex === 'number' ? message.fileIndex : 0
        if (
          !Number.isInteger(idx) ||
          idx < 0 ||
          idx >= this.activeBatchFiles.length ||
          (this.streamTx === this.transferId && this.streamFileIndex === idx)
        )
          return this.cancelTransfer('Duplicate or invalid file transfer start.')
        this.streamTx = this.transferId
        this.streamFileIndex = idx
        this.batchIndex = idx
        const resuming = this.resumeAtIndex === idx
        this.resumeAtIndex = -1
        if (!resuming) {
          this.receivedChunks = []
          this.receivedBytes = 0
          this.expectedSequence = 0
        }
        const activeFile = this.activeBatchFiles[idx]
        const totalSize = Math.max(
          1,
          this.view.file.batch?.totalSize || activeFile.size,
        )
        const totalReceived = this.completedBatchBytes + this.receivedBytes
        this.updateFile({
          file: activeFile,
          batchIndex: idx,
          progress: totalReceived / totalSize,
          received: totalReceived,
          fileProgress: this.receivedBytes / Math.max(1, activeFile.size),
          fileReceived: this.receivedBytes,
        })
        return
      }
      if (
        message.type === 'end' &&
        this.view.file.direction === 'receive' &&
        this.view.file.phase === 'receiving'
      ) {
        void this.finishIncoming(message.bytes, message.fileIndex)
        return
      }
      if (message.type === 'verified' && this.view.file.direction === 'send') {
        const idx = typeof message.fileIndex === 'number' ? message.fileIndex : this.batchIndex
        if (idx !== this.batchIndex) return
        const files = this.activeBatchFiles
        const currentFile = files[idx]
        if (currentFile) this.completedBatchBytes += currentFile.size
        this.verifiedResolver?.(true)
        this.verifiedResolver = null
        if (idx >= files.length - 1 && this.view.file.phase !== 'complete') {
          const total = files.reduce((s, f) => s + f.size, 0)
          this.updateFile({
            phase: 'verifying',
            progress: 1,
            received: total,
            fileProgress: 1,
            fileReceived: currentFile?.size || 0,
          })
        }
        return
      }
      if (message.type === 'failed') {
        this.partialCheckpoint = null
        this.cancelTransfer(
          'The receiving device rejected the file integrity check.',
        )
      }
      return
    }
    if (
      !(data instanceof ArrayBuffer) ||
      this.streamTx !== this.transferId ||
      this.streamFileIndex !== this.batchIndex ||
      this.view.file.direction !== 'receive' ||
      this.view.file.phase !== 'receiving'
    )
      return
    const chunk = decodeChunk(data),
      file = this.activeBatchFiles[this.batchIndex] || this.view.file.file
    if (
      !chunk ||
      !file ||
      !chunk.payload.byteLength ||
      chunk.sequence !== this.expectedSequence ||
      this.receivedBytes + chunk.payload.byteLength > file.size
    )
      return this.cancelTransfer('Malformed file data was rejected.')
    this.receivedChunks.push(chunk.payload)
    this.expectedSequence++
    this.receivedBytes += chunk.payload.byteLength
    this.updateIncomingProgress(false)
  }
  private updateIncomingProgress(force: boolean) {
    const file = this.activeBatchFiles[this.batchIndex] || this.view.file.file,
      now = performance.now()
    if (!file) return
    const totalSize = Math.max(1, this.view.file.batch?.totalSize || file.size)
    const overallReceived = this.completedBatchBytes + this.receivedBytes
    const elapsed = Math.max(0.001, (now - this.startedAt) / 1000),
      deltaBytes = Math.max(0, overallReceived - this.sessionResumeBytes),
      speed = deltaBytes / elapsed
    if (!force && this.receivedBytes !== file.size && now - this.lastAck < 100)
      return
    this.armTimeout()
    if (now - this.lastRenewal > 10000) {
      this.send({
        type: 'file-progress',
        tx: this.transferId,
        epoch: this.epoch,
        received: overallReceived,
      })
      this.lastRenewal = now
    }
    this.updateFile({
      received: overallReceived,
      progress: overallReceived / totalSize,
      fileReceived: this.receivedBytes,
      fileProgress: this.receivedBytes / Math.max(1, file.size),
      speed,
      eta: speed ? (totalSize - overallReceived) / speed : null,
    })
    if (
      force ||
      this.receivedBytes === file.size ||
      now - this.lastAck >= 100
    ) {
      this.lastAck = now
      this.channel?.send(
        JSON.stringify({
          type: 'ack',
          tx: this.transferId,
          fileIndex: this.batchIndex,
          received: this.receivedBytes,
        }),
      )
    }
  }
  private confirm(received: number, fileIndex?: number) {
    if (typeof fileIndex === 'number' && fileIndex !== this.batchIndex) return
    const file = this.activeBatchFiles[this.batchIndex] || this.view.file.file
    if (
      !file ||
      !Number.isSafeInteger(received) ||
      received < this.confirmedBytes ||
      received > this.sentBytes
    )
      return this.cancelTransfer(
        'The receiver sent an invalid progress acknowledgment.',
      )
    this.confirmedBytes = received
    this.armTimeout()
    const totalSize = Math.max(1, this.view.file.batch?.totalSize || file.size)
    const overallReceived = this.completedBatchBytes + received
    const elapsed = Math.max(
        0.001,
        (performance.now() - this.startedAt) / 1000,
      ),
      deltaBytes = Math.max(0, overallReceived - this.sessionResumeBytes),
      speed = deltaBytes / elapsed
    this.updateFile({
      received: overallReceived,
      progress: overallReceived / totalSize,
      fileReceived: received,
      fileProgress: received / Math.max(1, file.size),
      speed,
      eta: speed ? (totalSize - overallReceived) / speed : null,
    })
  }
  private async finishIncoming(bytes: number | undefined, fileIndex?: number) {
    const tx = this.transferId
    const idx = typeof fileIndex === 'number' ? fileIndex : this.batchIndex
    const files = this.activeBatchFiles.length
      ? this.activeBatchFiles
      : this.view.file.file
        ? [this.view.file.file]
        : []
    const file = files[idx]
    if (!file || idx !== this.batchIndex || bytes !== file.size || this.receivedBytes !== file.size)
      return this.cancelTransfer('The file ended before all bytes arrived.')
    this.updateIncomingProgress(true)
    const totalSize = Math.max(1, this.view.file.batch?.totalSize || file.size)
    const overallReceived = this.completedBatchBytes + file.size
    this.updateFile({
      phase: 'verifying',
      progress: overallReceived / totalSize,
      fileProgress: 1,
      fileReceived: file.size,
      eta: idx === files.length - 1 ? 0 : this.view.file.eta,
    })
    try {
      const blob = new Blob(this.receivedChunks, {
          type: file.type || 'application/octet-stream',
        }),
        digest = await sha256(blob)
      if (tx !== this.transferId) return
      if (digest !== file.sha256) {
        this.partialCheckpoint = null
        throw Error(`SHA-256 integrity verification failed for ${file.name}.`)
      }
      const assembled = new File([blob], file.name, {
        type: file.type || 'application/octet-stream',
        lastModified: Date.now(),
      })
      this.partialReceivedFiles[idx] = assembled
      this.receivedChunks = []
      this.completedBatchBytes += file.size
      this.channel?.send(
        JSON.stringify({ type: 'verified', tx, fileIndex: idx }),
      )
      if (idx + 1 < files.length) {
        const nextFile = files[idx + 1]
        this.partialCheckpoint = {
          batchKey: files.map((f) => f.sha256).join('|'),
          completedFiles: this.partialReceivedFiles.filter((f): f is File => !!f),
          currentIndex: idx + 1,
          currentChunks: [],
          currentBytes: 0,
          currentSequence: 0,
        }
        this.batchIndex = idx + 1
        this.receivedBytes = 0
        this.expectedSequence = 0
        this.streamFileIndex = -1
        this.updateFile({
          phase: 'receiving',
          file: nextFile,
          batchIndex: idx + 1,
          progress: this.completedBatchBytes / totalSize,
          received: this.completedBatchBytes,
          fileProgress: 0,
          fileReceived: 0,
        })
        return
      }
      this.receivedFileList = this.partialReceivedFiles.filter(
        (f): f is File => !!f,
      )
      this.partialReceivedFiles = []
      this.partialCheckpoint = null
      this.stagedEntries = []
      if (
        !this.send({
          type: 'file-complete',
          epoch: this.epoch,
          tx: this.transferId,
        })
      )
        throw Error(
          'Connection interrupted before acknowledgment. Retry the transfer.',
        )
      this.updateFile({
        phase: 'complete',
        progress: 1,
        received: this.completedBatchBytes,
        fileProgress: 1,
        fileReceived: file.size,
        eta: 0,
      })
      this.stopTimeout()
    } catch (error) {
      this.partialCheckpoint = null
      this.cancelTransfer(
        error instanceof Error
          ? error.message
          : 'Integrity verification failed.',
      )
    }
  }
  private async pump(
    startFileIndex = 0,
    startByteOffset = 0,
    startSequence = 0,
  ) {
    const entries = this.stagedEntries,
      files = this.activeBatchFiles.length
        ? this.activeBatchFiles
        : entries.map((e) => e.descriptor),
      channel = this.channel,
      tx = this.transferId
    if (
      !entries.length ||
      entries.length !== files.length ||
      !channel ||
      channel.readyState !== 'open' ||
      !tx ||
      this.pumping
    )
      return
    this.pumping = true
    const run = ++this.pumpSeq
    const totalBatchBytes = Math.max(
      1,
      files.reduce((s, f) => s + f.size, 0),
    )
    this.completedBatchBytes = 0
    for (let k = 0; k < startFileIndex && k < files.length; k++)
      this.completedBatchBytes += files[k].size
    this.sessionResumeBytes = this.completedBatchBytes + startByteOffset
    this.startedAt = performance.now()
    try {
      const limit = (this.pc?.sctp?.maxMessageSize || 65536) - 12
      if (limit < 1) throw Error('Negotiated message limit is too small')
      for (let idx = startFileIndex; idx < entries.length; idx++) {
        if (this.transferId !== tx || channel.readyState !== 'open') break
        this.batchIndex = idx
        const entry = entries[idx],
          file = entry.file
        const offsetStart =
          idx === startFileIndex && startByteOffset <= file.size
            ? startByteOffset
            : 0
        let sequence = idx === startFileIndex ? startSequence : 0
        this.sentBytes = offsetStart
        this.confirmedBytes = offsetStart
        this.updateFile({
          phase: 'sending',
          file: entry.descriptor,
          batchIndex: idx,
          progress: (this.completedBatchBytes + offsetStart) / totalBatchBytes,
          received: this.completedBatchBytes + offsetStart,
          fileProgress: offsetStart / Math.max(1, file.size),
          fileReceived: offsetStart,
          speed: 0,
          eta: null,
        })
        channel.send(JSON.stringify({ type: 'start', tx, fileIndex: idx }))
        let slab = new ArrayBuffer(0),
          slabStart = 0
        while (
          this.sentBytes < file.size &&
          this.transferId === tx &&
          channel.readyState === 'open'
        ) {
          while (
            channel.bufferedAmount > 1024 * 1024 &&
            channel.readyState === 'open' &&
            this.transferId === tx
          )
            await this.waitForBuffer(channel)
          if (channel.readyState !== 'open' || this.transferId !== tx) break
          const chunkSize = Math.min(
            limit,
            sequence < 8
              ? 16384
              : channel.bufferedAmount < 131072
                ? 32768
                : CHUNK_BYTES,
          )
          if (this.sentBytes >= slabStart + slab.byteLength) {
            slabStart = this.sentBytes
            slab = await file
              .slice(slabStart, slabStart + 512 * 1024)
              .arrayBuffer()
          }
          const end = Math.min(
            slabStart + slab.byteLength,
            this.sentBytes + chunkSize,
          )
          if (this.transferId !== tx) break
          channel.send(
            encodeChunk(
              sequence++,
              new Uint8Array(
                slab,
                this.sentBytes - slabStart,
                end - this.sentBytes,
              ),
            ),
          )
          this.sentBytes = end
        }
        if (
          this.transferId === tx &&
          this.sentBytes === file.size &&
          channel.readyState === 'open'
        ) {
          const verified = this.awaitVerified()
          channel.send(
            JSON.stringify({
              type: 'end',
              tx,
              fileIndex: idx,
              bytes: file.size,
            }),
          )
          const ok = await verified
          if (!ok || this.transferId !== tx) break
        } else {
          break
        }
      }
    } catch {
      if (this.transferId === tx)
        this.cancelTransfer(
          'The private data channel interrupted the transfer. Retry the throw.',
        )
    } finally {
      if (this.pumpSeq === run) this.pumping = false
    }
  }
  private waitForBuffer(channel: RTCDataChannel) {
    return new Promise<void>((resolve) => {
      let settled = false
      const timer = window.setTimeout(settle, 1800)
      function settle() {
        if (settled) return
        settled = true
        clearTimeout(timer)
        channel.removeEventListener('bufferedamountlow', settle)
        resolve()
      }
      channel.addEventListener('bufferedamountlow', settle, { once: true })
    })
  }
  private connect() {
    const auth = this.auth
    if (!auth || this.ws || this.stopped || this.down) return
    let ws: WebSocket
    try {
      ws = new WebSocket(resolveSignalUrl())
    } catch (error) {
      this.fail(error instanceof Error ? error.message : 'The relay could not open a connection.')
      return
    }
    this.ws = ws
    let first = true
    this.lastBeat = Date.now()
    this.heartbeat = window.setInterval(() => {
      if (Date.now() - this.lastBeat > 7800) {
        ws.close()
        return
      }
      if (this.auth?.type === 'resume' && !first) this.send({ type: 'beat' })
    }, 1800)
    ws.onopen = () => {
      if (ws === this.ws) this.send(auth)
    }
    ws.onmessage = (event) => {
      if (ws !== this.ws) return
      let msg: Packet
      try {
        msg = JSON.parse(event.data)
      } catch {
        ws.close()
        return
      }
      this.lastBeat = Date.now()
      if (msg.type === 'error' || msg.type === 'ended') {
        const code = msg.type === 'error' ? msg.code : 'expired-session'
        const issue: LinkIssue =
          code === 'expired-session'
            ? {
                kind: 'expired-session',
                title: 'Pairing session expired',
                detail: msg.message,
              }
            : code === 'invalid-link' || code === 'invite-used'
              ? {
                  kind: 'invalid-link',
                  title: code === 'invite-used' ? 'Pairing link already used' : 'Invalid pairing link',
                  detail: msg.message,
                }
              : {
                  kind: 'signaling-unavailable',
                  title: 'Signaling error',
                  detail: msg.message,
                }
        this.fail(msg.message, issue)
        return
      }
      if (msg.type === 'busy') {
        if (this.attempts === 2) this.hooks.onError(msg.message)
        return
      }
      if (msg.type === 'welcome') {
        this.iceServers = msg.iceServers || []
        this.auth = {
          type: 'resume',
          id: msg.id,
          role: msg.role,
          key: auth.key,
        }
        saveAuth(this.auth)
        if (location.hash.startsWith('#join='))
          history.replaceState(null, '', location.pathname + location.search)
        return
      }
      if (msg.type === 'ice-config') {
        this.iceServers = msg.servers
        try {
          this.pc?.setConfiguration({
            iceServers: msg.servers.length ? msg.servers : FREE_STUN,
          })
        } catch {}
        return
      }
      if (msg.type === 'signal') {
        this.signals = this.signals.then(() => {
          if (this.ws === ws) return this.receiveSignal(msg.data)
        })
        return
      }
      if (msg.type === 'file-offer') {
        const files =
          Array.isArray(msg.files) && msg.files.length
            ? msg.files
            : [msg.file]
        if (
          !files.length ||
          files.length > MAX_BATCH_FILES ||
          !files.every(usableDescriptor) ||
          files.reduce((s, f) => s + f.size, 0) > this.maxBatchLimit()
        ) {
          this.send({
            type: 'file-cancel',
            epoch: msg.epoch,
            tx: msg.tx,
            message: 'Malformed file offer.',
          })
          return
        }
        this.transferId = msg.tx
        this.activeBatchFiles = files
        this.batchIndex = 0
        this.completedBatchBytes = 0
        this.streamTx = null
        this.streamFileIndex = -1
        this.savedFile = this.view.file.file ? this.view.file : null
        this.receivedChunks = []
        const batch = describeBatch(files)
        const batchKey = files.map((f) => f.sha256).join('|')
        const cp =
          this.partialCheckpoint?.batchKey === batchKey &&
          this.partialCheckpoint.currentIndex < files.length
            ? this.partialCheckpoint
            : null
        if (!cp) this.partialCheckpoint = null
        const resumeCandidate = cp
          ? {
              batchKey,
              completedCount: cp.currentIndex,
              totalCount: files.length,
              receivedBytes:
                files
                  .slice(0, cp.currentIndex)
                  .reduce((s, f) => s + f.size, 0) + cp.currentBytes,
              totalSize: batch.totalSize,
            }
          : null
        this.update({ resumeCandidate })
        this.updateFile({
          phase: 'awaiting',
          direction: 'receive',
          file: files[0],
          batch,
          batchIndex: 0,
          progress: 0,
          received: 0,
          fileProgress: 0,
          fileReceived: 0,
          speed: 0,
          eta: null,
          error: null,
        })
        this.hooks.onIncomingFile(files[0], files)
        return
      }
      if (msg.type === 'file-accepted') {
        if (msg.tx === this.transferId && this.view.file.direction === 'send') {
          const idx =
            typeof msg.resumeFileIndex === 'number' ? msg.resumeFileIndex : 0
          const bytes =
            typeof msg.resumeBytes === 'number' ? msg.resumeBytes : 0
          const seq =
            typeof msg.resumeSequence === 'number' ? msg.resumeSequence : 0
          void this.pump(idx, bytes, seq)
        }
        return
      }
      if (msg.type === 'file-cancelled') {
        if (msg.tx === this.transferId) {
          const rejectOrHash = /declined|rejected|integrity|SHA-256|Malformed/i.test(
            msg.message,
          )
          this.cancelTransfer(msg.message, !rejectOrHash)
        }
        return
      }
      if (msg.type === 'entity-result') {
        if (msg.tx !== this.entityTx) return
        this.entityTx = null
        this.update({ entityRequesting: false })
        this.hooks.onError(msg.message)
        return
      }
      if (msg.type !== 'snapshot') return
      const previous = this.view
      const entityPending =
        msg.pendingKind === 'entity-offer'
          ? 'offer'
          : msg.pendingKind === 'entity-request'
            ? 'request'
            : null
      const entityRequesting =
        msg.pendingKind === 'entity-request' && msg.pendingFrom === msg.role
      const entitySending =
        msg.pendingKind === 'entity-offer' && msg.pendingFrom === msg.role
      if (
        msg.pending &&
        msg.pendingKind?.startsWith('entity-') &&
        msg.pendingFrom
      ) {
        this.entityTx = msg.pending
        if (
          msg.pendingKind === 'entity-offer' &&
          msg.pendingFrom !== msg.role &&
          previous.entityPending !== 'offer'
        )
          this.hooks.onIncomingEntity(msg.pending)
        if (
          msg.pendingKind === 'entity-request' &&
          msg.pendingFrom !== msg.role &&
          previous.entityPending !== 'request'
        )
          this.hooks.onEntityRequest(msg.pending)
      } else if (!msg.pending) {
        this.entityTx = null
      }
      if (
        previous.entityRequesting &&
        msg.reason === 'rejected' &&
        !msg.pending
      )
        this.hooks.onError('The entity request could not be completed. Ask the owner to send or offer it.')
      if (
        previous.entityPending &&
        msg.reason === 'rejected' &&
        !msg.pending
      )
        this.hooks.onError('The entity handoff could not be completed. Try again.')
      if (
        ['restore', 'rejected', 'cancelled'].includes(msg.reason) &&
        ['awaiting', 'sending', 'receiving', 'verifying'].includes(
          this.view.file.phase,
        )
      ) {
        this.finishFileOffer('transfer_failed')
        const hadProgress =
          this.view.file.direction === 'receive' &&
          (this.receivedBytes > 0 || this.partialReceivedFiles.some(Boolean))
        if (hadProgress && this.activeBatchFiles.length && msg.reason !== 'rejected') {
          this.partialCheckpoint = {
            batchKey: this.activeBatchFiles.map((f) => f.sha256).join('|'),
            completedFiles: this.partialReceivedFiles.filter((f): f is File => !!f),
            currentIndex: this.batchIndex,
            currentChunks: [...this.receivedChunks],
            currentBytes: this.receivedBytes,
            currentSequence: this.expectedSequence,
          }
        }
        this.stopTimeout()
        this.pumping = false
        this.verifiedResolver?.(false)
        this.verifiedResolver = null
        this.outgoing = false
        this.transferId = null
        this.streamTx = null
        this.streamFileIndex = -1
        this.receivedChunks = []
        this.receivedBytes = 0
        this.partialReceivedFiles = []
        const descriptors = this.stagedEntries.map((e) => e.descriptor)
        if (descriptors.length && this.view.file.direction === 'send')
          this.updateFile({
            phase: 'ready',
            direction: 'send',
            file: descriptors[0],
            batch: describeBatch(descriptors),
            batchIndex: 0,
            progress: 0,
            received: 0,
            fileProgress: 0,
            fileReceived: 0,
            speed: 0,
            eta: null,
            error: 'The transfer was interrupted. Ready to retry.',
          })
        else
          this.updateFile({
            ...emptyTransfer(),
            phase: 'cancelled',
            error:
              'The transfer was interrupted. Ask the sender to throw it again.',
          })
      }
      if (msg.reason === 'transfer') {
        this.finishFileOffer('transfer_success')
        this.transferId = null
        this.streamTx = null
        this.streamFileIndex = -1
        this.savedFile = null
        this.outgoing = false
        this.pumping = false
        this.verifiedResolver = null
        this.stopTimeout()
        if (this.view.file.direction === 'send') {
          const totalSize = this.view.file.batch?.totalSize || this.view.file.file?.size || 0
          this.stagedEntries = []
          this.activeBatchFiles = []
          this.update({ payload: null, stagedFiles: [] })
          this.updateFile({
            phase: 'complete',
            progress: 1,
            received: totalSize,
            fileProgress: 1,
            fileReceived: this.view.file.file?.size || 0,
            eta: 0,
            error: null,
          })
        } else if (this.view.file.direction === 'receive') {
          const delivered = this.activeBatchFiles.length
            ? this.activeBatchFiles
            : this.view.file.file
              ? [this.view.file.file]
              : []
          this.activeBatchFiles = []
          this.update({
            payload: null,
            stagedFiles: [],
            receivedFile: delivered[0] || this.view.file.file,
            receivedFiles: delivered,
            resumeCandidate: null,
          })
        }
      }
      const active = msg.owner === msg.role && !msg.pending && !this.outgoing,
        deliver =
          active &&
          ((first && auth.type === 'resume') || (!first && !previous.active))
      this.epoch = msg.epoch
      if (deliver)
        this.hooks.onReceive(
          msg.state,
          msg.entry,
          msg.reason === 'transfer' || msg.reason === 'entity-transfer'
            ? 'transfer'
            : 'restore',
        )
      // Promote queued files into the entity payload when ownership arrives via empty handoff or restore
      if (
        active &&
        msg.reason !== 'transfer' &&
        !this.stagedEntries.length &&
        this.queuedEntries.length &&
        !['awaiting', 'sending', 'receiving', 'verifying', 'hashing'].includes(
          this.view.file.phase,
        )
      ) {
        this.stagedEntries = this.queuedEntries
        this.queuedEntries = []
        this.queueRevision++
      }
      const stagedDescriptors = this.stagedEntries.map((e) => e.descriptor)
      const queuedDescriptors = this.queuedEntries.map((e) => e.descriptor)
      const queuedLabel =
        queuedDescriptors.length === 0
          ? null
          : queuedDescriptors.length === 1
            ? queuedDescriptors[0].name
            : `${queuedDescriptors.length} files`
      const promotedFile =
        stagedDescriptors.length &&
        ['empty', 'complete', 'cancelled'].includes(this.view.file.phase)
          ? {
              ...emptyTransfer(),
              phase: 'ready' as const,
              direction: 'send' as const,
              file: stagedDescriptors[0],
              batch: describeBatch(stagedDescriptors),
              batchIndex: 0,
              connection: this.view.file.connection,
            }
          : undefined
      this.update({
        confirmation: msg.confirmation,
        status: msg.confirmation
          ? 'waiting'
          : msg.online
            ? 'paired'
            : msg.claimed
              ? 'reconnecting'
              : 'waiting',
        active,
        paired: msg.online,
        entityPending,
        entitySending,
        entityRequesting,
        transferring:
          ((msg.pendingKind === 'file' || msg.pendingKind === 'entity-offer') &&
            !!msg.pending) ||
          this.outgoing ||
          ['awaiting', 'sending', 'receiving', 'verifying'].includes(
            (promotedFile || this.view.file).phase,
          ),
        self: msg.role,
        edge: msg.edge,
        payload: stagedDescriptors[0] || null,
        stagedFiles: stagedDescriptors,
        inviteUrl: msg.inviteUrl,
        pairingCode: (msg as Snapshot).pairingCode || null,
        queuedFiles: queuedDescriptors,
        queuedFileName: queuedLabel,
        sessionId: msg.id,
        transfers: msg.transfers,
        ...(promotedFile ? { file: promotedFile } : {}),
      })
      if (msg.online && this.pairingPending) {
        this.pairingPending = false
        this.hooks.onAnalytics?.('pairing_success')
      }
      if (msg.online) this.ensurePeer()
      else {
        this.closePeer()
        this.retryCount = 0
        clearTimeout(this.retryTimer)
        this.retryTimer = 0
      }
      this.attempts = 0
      if (first && auth.type === 'create' && this.latest) {
        this.lastPublish = -Infinity
        this.publish(this.latest)
      }
      first = false
      if (msg.inviteUrl) {
        this.settle?.resolve(msg.inviteUrl)
        this.settle = null
        this.pairing = null
      }
    }
    ws.onclose = () => {
      if (this.ws !== ws) return
      this.ws = null
      if (this.transferId && this.view.transferring)
        this.cancelTransfer(
          'Connection interrupted. Throw the original again after reconnection.',
          true,
        )
      this.closePeer()
      clearInterval(this.heartbeat)
      if (!this.auth || this.stopped || this.down) return
      if (
        (auth.type === 'create' &&
          this.auth.type === 'create' &&
          this.attempts >= 1) ||
        (['join', 'join-code'].includes(auth.type) &&
          first &&
          this.attempts >= 2)
      ) {
        if (!navigator.onLine) {
          this.fail('You appear to be offline.', {
            kind: 'website-unreachable',
            title: 'Internet connection offline',
            detail: 'Reconnect to Wi-Fi or mobile data to pair and transfer files.',
          })
          return
        }
        const msg = 'Could not reach the signaling server. Check your internet connection or firewall and try again.'
        this.fail(msg, {
          kind: 'signaling-unavailable',
          title: 'Signaling server unavailable',
          detail: msg,
        })
        return
      }
      this.update({
        status: 'reconnecting',
        inviteUrl: null,
        pairingCode: null,
        active: false,
        paired: false,
        transferring: false,
      })
      this.timer = window.setTimeout(
        () => this.connect(),
        Math.min(6000, 350 * 2 ** Math.min(5, this.attempts++)) +
          Math.random() * 220,
      )
    }
  }
}
