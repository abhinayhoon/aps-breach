/** Binary transfer primitives. File bytes never enter the signaling relay. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024
export const MAX_BATCH_BYTES = 300 * 1024 * 1024
export const MAX_BATCH_FILES = 50
export const CHUNK_BYTES = 24 * 1024
export const FRAME_HEADER_BYTES = 12

export interface FileDescriptor {
  id: string
  name: string
  extension: string
  size: number
  type: string
  sha256: string
}

/** A batch of files for multi-file transfer. */
export interface BatchDescriptor {
  files: FileDescriptor[]
  totalSize: number
  id: string
}

export type TransferPhase = 'empty' | 'hashing' | 'ready' | 'awaiting' | 'sending' | 'receiving' | 'verifying' | 'complete' | 'failed' | 'cancelled'
export interface TransferView {
  phase: TransferPhase
  direction: 'send' | 'receive' | null
  file: FileDescriptor | null
  /** Batch descriptor when transferring one or more files */
  batch: BatchDescriptor | null
  /** Index of the currently-transferring file in the batch (0-based) */
  batchIndex: number
  /** Overall batch progress (0..1) and bytes */
  progress: number
  received: number
  /** Current individual file progress (0..1) and bytes */
  fileProgress: number
  fileReceived: number
  speed: number
  eta: number | null
  error: string | null
  connection: 'direct' | 'relayed' | 'unknown' | 'connecting' | 'unavailable'
}

export const emptyTransfer = (): TransferView => ({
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
})

export function extension(name: string) {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase().slice(0, 14) : 'FILE'
}
export function makeId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(18)), value => value.toString(16).padStart(2, '0')).join('')
}
export function describe(file: File, sha256: string): FileDescriptor {
  return { id: makeId(), name: file.name, extension: extension(file.name), size: file.size, type: file.type.slice(0, 120), sha256 }
}
export function describeBatch(files: FileDescriptor[]): BatchDescriptor {
  return { files, totalSize: files.reduce((s, f) => s + f.size, 0), id: makeId() }
}
export function formatBytes(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + ' KB'
  return (bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0) + ' MB'
}
export function formatTime(seconds: number | null) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—'
  if (seconds < 60) return Math.ceil(seconds) + ' sec'
  return Math.ceil(seconds / 60) + ' min'
}
export function materialFor(type: string, name: string) {
  const value = (type + ' ' + name).toLowerCase()
  if (/image|\.(png|jpe?g|webp|gif|heic|svg)$/.test(value)) return 1
  if (/pdf|document|text|\.(pdf|docx?|pages|txt|md|csv|xls[xm]?|pptx?)$/.test(value)) return 2
  if (/audio|video|\.(mp[34]|mov|wav|webm|mkv)$/.test(value)) return 3
  return 0
}
export function canPreview(type: string, name: string) {
  const safeTypes: Record<string, string> = {
    'image/avif': 'avif',
    'image/bmp': 'bmp',
    'image/gif': 'gif',
    'image/jpeg': 'jpe?g',
    'image/png': 'png',
    'image/webp': 'webp',
  }
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  const expected = safeTypes[type.toLowerCase()]
  return !!expected && new RegExp(`^(?:${expected})$`).test(extension)
}

// SHA-256 runs over Blob slices so a 100 MB file is neither Base64 encoded nor
// copied into one giant ArrayBuffer. It deliberately yields between chunks.
const words = new Uint32Array(64)
const constants = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
])
const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))

class SHA256 {
  private state = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19])
  private block = new Uint8Array(64)
  private used = 0
  private length = 0
  update(data: Uint8Array) {
    this.length += data.byteLength
    let offset = 0
    while (offset < data.length) {
      const take = Math.min(64 - this.used, data.length - offset)
      this.block.set(data.subarray(offset, offset + take), this.used)
      this.used += take; offset += take
      if (this.used === 64) { this.compress(this.block); this.used = 0 }
    }
  }
  private compress(block: Uint8Array) {
    for (let i = 0; i < 16; i++) words[i] = (block[i * 4] << 24) | (block[i * 4 + 1] << 16) | (block[i * 4 + 2] << 8) | block[i * 4 + 3]
    for (let i = 16; i < 64; i++) {
      const a = words[i - 15], b = words[i - 2]
      words[i] = (words[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + words[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))) >>> 0
    }
    let [a,b,c,d,e,f,g,h] = this.state
    for (let i = 0; i < 64; i++) {
      const choose = (e & f) ^ (~e & g), major = (a & b) ^ (a & c) ^ (b & c)
      const next1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + choose + constants[i] + words[i]) >>> 0
      const next2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + major) >>> 0
      h = g; g = f; f = e; e = (d + next1) >>> 0; d = c; c = b; b = a; a = (next1 + next2) >>> 0
    }
    const s = this.state
    s[0] = (s[0] + a) >>> 0; s[1] = (s[1] + b) >>> 0; s[2] = (s[2] + c) >>> 0; s[3] = (s[3] + d) >>> 0
    s[4] = (s[4] + e) >>> 0; s[5] = (s[5] + f) >>> 0; s[6] = (s[6] + g) >>> 0; s[7] = (s[7] + h) >>> 0
  }
  digest() {
    const bits = this.length * 8
    this.block[this.used++] = 0x80
    if (this.used > 56) { this.block.fill(0, this.used); this.compress(this.block); this.used = 0 }
    this.block.fill(0, this.used, 56)
    const high = Math.floor(bits / 0x100000000), low = bits >>> 0
    this.block[56] = high >>> 24; this.block[57] = high >>> 16; this.block[58] = high >>> 8; this.block[59] = high
    this.block[60] = low >>> 24; this.block[61] = low >>> 16; this.block[62] = low >>> 8; this.block[63] = low
    this.compress(this.block)
    return Array.from(this.state, n => n.toString(16).padStart(8, '0')).join('')
  }
}

export async function sha256(blob: Blob, onProgress?: (progress: number) => void) {
  const hash = new SHA256(), block = 1024 * 1024
  for (let offset = 0; offset < blob.size; offset += block) {
    hash.update(new Uint8Array(await blob.slice(offset, Math.min(blob.size, offset + block)).arrayBuffer()))
    onProgress?.(Math.min(1, (offset + block) / Math.max(1, blob.size)))
    if (offset && offset % (block * 8) === 0) await new Promise<void>(resolve => setTimeout(resolve, 0))
  }
  return hash.digest()
}

export function encodeChunk(sequence: number, payload: ArrayBuffer | Uint8Array<ArrayBuffer>) {
  const frame = new ArrayBuffer(FRAME_HEADER_BYTES + payload.byteLength), view = new DataView(frame)
  view.setUint8(0, 0x42); view.setUint8(1, 0x52); view.setUint8(2, 1); view.setUint8(3, 0)
  view.setUint32(4, sequence); view.setUint32(8, payload.byteLength)
  new Uint8Array(frame, FRAME_HEADER_BYTES).set(payload instanceof Uint8Array ? payload : new Uint8Array(payload))
  return frame
}
export function decodeChunk(frame: ArrayBuffer) {
  if (frame.byteLength < FRAME_HEADER_BYTES) return null
  const view = new DataView(frame)
  if (view.getUint8(0) !== 0x42 || view.getUint8(1) !== 0x52 || view.getUint8(2) !== 1 || view.getUint8(3) !== 0) return null
  const size = view.getUint32(8)
  if (!size || size > 32768 || size !== frame.byteLength - FRAME_HEADER_BYTES) return null
  return { sequence: view.getUint32(4), payload: frame.slice(FRAME_HEADER_BYTES) }
}
