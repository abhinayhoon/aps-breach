import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { WebSocketServer, WebSocket } from 'ws'

const roles = ['host', 'guest']
const opposite = { right: 'left', left: 'right', top: 'bottom', bottom: 'top' }
const other = role => role === 'host' ? 'guest' : 'host'
const token = size => randomBytes(size).toString('base64url')
const digest = value => createHash('sha256').update(value).digest()
const secretOK = value => typeof value === 'string' && /^[\w-]{32,64}$/.test(value)
const matches = (stored, value) => stored && secretOK(value) && timingSafeEqual(stored, digest(value))
const send = (socket, data) => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data))
}
const limits = { x: 4, y: 4, vx: 128, vy: 128, angle: 1e7, spin: 1000, stretch: 20, fragment: 1, phase: 1e8 }
const rest = { x: 0, y: 0, vx: 0, vy: 0, angle: 0, spin: 0, stretch: 0, fragment: 0, phase: 0, interaction: 'idle' }
const maxFileBytes = Math.min(100 * 1024 * 1024, Math.max(1, Number(process.env.MAX_FILE_BYTES) || 100 * 1024 * 1024))
const defaultMaxBatchBytes = Math.min(500 * 1024 * 1024, Math.max(maxFileBytes, Number(process.env.MAX_BATCH_BYTES) || 300 * 1024 * 1024))
const maxBatchFiles = 50

/** Generate a short human-readable pairing code (6 alphanumeric chars, uppercase). */
function shortCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // No I/O/0/1 to avoid confusion
  const bytes = randomBytes(6)
  return Array.from(bytes, b => chars[b % chars.length]).join('')
}

function readState(value) {
  if (!value || !['idle', 'grab', 'suspended'].includes(value.interaction)) return null
  const state = { interaction: value.interaction }
  for (const [key, limit] of Object.entries(limits)) {
    if (!Number.isFinite(value[key])) return null
    state[key] = Math.max(key === 'fragment' || key === 'phase' ? 0 : -limit, Math.min(limit, value[key]))
  }
  return state
}
function readFile(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !/^[\w-]{24,64}$/.test(value.id) ||
    typeof value.name !== 'string' || !value.name.length || value.name.length > 1024 || /[\0\r\n]/.test(value.name) ||
    typeof value.extension !== 'string' || value.extension.length > 14 || typeof value.type !== 'string' || value.type.length > 120 ||
    !Number.isSafeInteger(value.size) || value.size < 0 || value.size > maxFileBytes || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) return null
  return { id: value.id, name: value.name, extension: value.extension, type: value.type, size: value.size, sha256: value.sha256 }
}
function readBatch(msg, batchLimit) {
  const raw = Array.isArray(msg.files) ? msg.files : (msg.file ? [msg.file] : null)
  if (!raw || raw.length < 1 || raw.length > maxBatchFiles) return null
  const files = []
  let totalSize = 0
  for (const item of raw) {
    const file = readFile(item)
    if (!file) return null
    totalSize += file.size
    if (totalSize > batchLimit) return null
    files.push(file)
  }
  return { files, totalSize }
}
function signalOK(value) {
  if (!value || typeof value !== 'object' || JSON.stringify(value).length > 60_000) return false
  if (value.restart === true || value.iceRestart === true) return Object.keys(value).length === 1
  if (value.description) return typeof value.description.sdp === 'string' && value.description.sdp.length < 56_000 && ['offer', 'answer'].includes(value.description.type)
  return Object.hasOwn(value, 'candidate') && (value.candidate === null || (typeof value.candidate === 'object' && typeof value.candidate.candidate === 'string' && value.candidate.candidate.length < 2048))
}
let routeInterface, routeChecked = -Infinity
function macDefaultInterface() {
  if (process.platform !== 'darwin') return null
  if (performance.now() - routeChecked > 5000) {
    routeChecked = performance.now()
    try {
      const route = execFileSync('/sbin/route', ['-n', 'get', 'default'], { encoding: 'utf8', timeout: 250, stdio: ['ignore', 'pipe', 'ignore'] })
      routeInterface = route.match(/^\s*interface:\s*(\S+)/m)?.[1]
    } catch { routeInterface = null }
  }
  return routeInterface
}

export function lanAddress(preferred) {
  const candidates = Object.entries(networkInterfaces()).flatMap(([name, ips]) => {
    if (/^(utun|tun|tap|wg|docker|br-|veth|tailscale|awdl|llw|vmnet|vboxnet|virbr|zt)/i.test(name)) return []
    return (ips || []).filter(ip => !ip.internal && ip.family === 'IPv4' && !ip.address.startsWith('169.254.'))
      .map(ip => ({ name, address: ip.address }))
  })
  if (candidates.some(ip => ip.address === preferred)) return preferred
  if (candidates.length < 2) return candidates[0]?.address || null
  const primary = macDefaultInterface()
  return (candidates.find(ip => ip.name === primary) ||
    candidates.find(ip => /^(en\d|enp|eno|eth|wl|Wi-Fi|Ethernet)/i.test(ip.name)) || candidates[0]).address
}

export function resolvePairingOrigin(origin, publicOrigin, findLan = lanAddress) {
  const url = new URL(publicOrigin || origin)
  const host = url.hostname
  const loopback = ['localhost', '[::1]', '0.0.0.0'].includes(host) || host.endsWith('.localhost') || host.startsWith('127.')
  const lanLiteral = isIPv4(host) && /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  if (loopback || lanLiteral) {
    const address = typeof findLan === 'function' ? findLan(host) : findLan
    if (!address || (url.protocol === 'https:' && address !== host)) return null
    url.hostname = address
  }
  return url.origin
}

export function normalizePublicOrigin(value) {
  if (!value) return null
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('PUBLIC_ORIGIN must be an absolute HTTP(S) URL.')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('PUBLIC_ORIGIN must be an absolute HTTP(S) URL without credentials.')
  if (['localhost', '[::1]', '::1', '0.0.0.0'].includes(url.hostname) || url.hostname.startsWith('127.'))
    throw new Error('PUBLIC_ORIGIN cannot be a localhost or loopback address.')
  return url.origin
}

export function attachRelay(server, config = {}) {
  const { holdMs = 150_000, idleMs = 20 * 60_000, lifetimeMs = 2 * 3600_000, tickMs = 2000, publicOrigin = process.env.PUBLIC_ORIGIN, allowedOrigins = [], maxBatchBytes = defaultMaxBatchBytes, trustProxy = false } = config
  const pairingPublicOrigin = normalizePublicOrigin(publicOrigin)
  const pairingOrigin = origin => resolvePairingOrigin(origin, pairingPublicOrigin, config.lanAddress || lanAddress)
  const trustedOrigins = new Set(
    [pairingPublicOrigin, ...allowedOrigins.map(normalizePublicOrigin)].filter(Boolean),
  )
  const rooms = new Map()
  const pairingCodes = new Map()
  const creationRates = new Map()
  const joinRates = new Map()
  const clientIp = (req) => {
    if (trustProxy) {
      const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
      if (forwarded) return forwarded
    }
    return req.socket.remoteAddress
  }
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024, perMessageDeflate: false })
  const upgrade = (req, socket, head) => {
    if ((req.url || '').split('?')[0] !== '/socket') return
    let origin
    try { origin = new URL(req.headers.origin) } catch { socket.destroy(); return }
    const forwardedHost = trustProxy
      ? String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()
      : ''
    const originOk = ['http:', 'https:'].includes(origin.protocol) &&
      (origin.host === req.headers.host ||
        (forwardedHost && origin.host === forwardedHost) ||
        trustedOrigins.has(origin.origin))
    if (!originOk || wss.clients.size >= 2048) { socket.destroy(); return }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req, origin.origin))
  }
  server.on('upgrade', upgrade)
  function snapshot(room, reason = 'update') {
    for (const role of roles) send(room.sockets[role], {
      type: 'snapshot', reason, id: room.id, role, epoch: room.epoch, owner: room.owner, state: room.state,
      online: Boolean(room.confirmed && room.sockets[other(role)]?.iceReady), confirmation: room.keys.guest && !room.confirmed ? room.code : null, claimed: Boolean(room.keys.guest), pending: room.pending?.id || null, pendingKind: room.pending?.kind || null, pendingFrom: room.pending?.from || null,
      edge: role === 'host' ? room.edge : opposite[room.edge], entry: room.entry, transfers: room.transfers,
      inviteUrl: role === 'host' && room.invite && room.origin ? `${room.origin}/#join=${room.id}.${room.invite}` : null,
      pairingCode: role === 'host' && room.pairingCode ? room.pairingCode : undefined,
    })
  }
  function cancel(room, reason = 'restore', message = 'The transfer was interrupted.') {
    if (!room.pending) return
    const pending = room.pending
    room.pending = null
    room.epoch++
    if (pending.kind === 'file') {
      for (const role of roles)
        send(room.sockets[role], { type: 'file-cancelled', tx: pending.id, message })
    } else {
      send(room.sockets[pending.from], { type: 'entity-result', tx: pending.id, message })
    }
    snapshot(room, reason)
  }
  function commitEntity(room, owner, state) {
    room.owner = owner
    room.state = state
    room.entry = owner === 'host' ? room.edge : opposite[room.edge]
    room.pending = null
    room.transfers++
    room.epoch++
    room.touched = Date.now()
    snapshot(room, 'entity-transfer')
  }
  function end(room, message) {
    if (room.pairingCode) { pairingCodes.delete(room.pairingCode); room.pairingCode = null }
    rooms.delete(room.id)
    for (const role of roles) {
      const ws = room.sockets[role]
      if (!ws) continue
      ws.membership = null
      send(ws, { type: 'ended', message })
      ws.close(1000)
    }
  }
  function fail(ws, message, code = 'session-error') {
    send(ws, { type: 'error', code, message })
    ws.close(1008)
  }
  function allowJoinAttempt(ip, now) {
    const attempts = joinRates.get(ip) || { count: 0, since: now }
    if (now - attempts.since >= 60_000) {
      attempts.count = 0
      attempts.since = now
    }
    if (++attempts.count > 20) {
      joinRates.set(ip, attempts)
      return false
    }
    joinRates.set(ip, attempts)
    return true
  }
  function bind(room, role, ws) {
    if (room.sockets[role]) {
      send(ws, { type: 'busy', message: 'This screen is still connected in another tab.' })
      ws.close(1013)
      return
    }
    if (role === 'host' && room.invite) room.origin = pairingOrigin(ws.pageOrigin)
    room.sockets[role] = ws
    ws.membership = { room, role }
    room.touched = Date.now()
    if (room.confirmed && config.resolveIceServers && (!config.hasFreshIce || !config.hasFreshIce())) {
      ws.iceReady = false
      Promise.resolve()
        .then(() => config.resolveIceServers(room.id + '-' + role))
        .catch(() => config.iceServers?.(room.id + '-' + role) || [])
        .then(iceServers => {
          if (!rooms.has(room.id) || room.sockets[role] !== ws || ws.readyState !== WebSocket.OPEN) return
          ws.iceReady = true
          send(ws, { type: 'welcome', id: room.id, role, iceServers })
          snapshot(room, 'welcome')
        })
      return
    }
    ws.iceReady = true
    send(ws, { type: 'welcome', id: room.id, role, iceServers: room.confirmed ? config.iceServers?.(room.id + '-' + role) : undefined })
    snapshot(room, 'welcome')
  }
  function admit(ws, msg, origin, ip) {
    if (msg.type === 'join-code') {
      // Manual pairing code join
      if (typeof msg.code !== 'string' || !/^[A-HJ-NP-Z2-9]{6}$/i.test(msg.code)) return fail(ws, 'Invalid pairing code.', 'invalid-link')
      if (!secretOK(msg.key)) return fail(ws, 'Invalid session credentials.', 'invalid-link')
      if (!allowJoinAttempt(ip, Date.now())) return fail(ws, 'Too many pairing attempts. Wait a minute and try again.', 'rate-limited')
      const code = msg.code.toUpperCase()
      const roomId = pairingCodes.get(code)
      if (!roomId) return fail(ws, 'This pairing code is invalid or has expired. Ask the other device for a new code.', 'expired-session')
      const room = rooms.get(roomId)
      if (!room) return fail(ws, 'This session has expired. Ask the other device for a new code.', 'expired-session')
      if (room.keys.guest) return fail(ws, 'This pairing code has already been used.', 'invite-used')
      // Join via code — treat like invite join but skip invite token check
      room.keys.guest = digest(msg.key)
      room.invite = null
      pairingCodes.delete(code)
      room.pairingCode = null
      return bind(room, 'guest', ws)
    }
    if (!secretOK(msg.key)) return fail(ws, 'Invalid session credentials.', 'invalid-link')
    if (msg.type === 'create') {
      for (const room of rooms.values()) if (matches(room.keys.host, msg.key)) return bind(room, 'host', ws)
      const reachable = pairingOrigin(origin)
      if (!reachable) return fail(ws, 'A reachable pairing address could not be determined. Set PUBLIC_ORIGIN to a trusted public HTTPS address, or connect both devices to the same Wi-Fi network.', 'signaling-unavailable')
      const now = Date.now()
      const attempts = creationRates.get(ip) || { count: 0, since: now }
      if (now - attempts.since > 60_000) { attempts.count = 0; attempts.since = now }
      creationRates.set(ip, attempts)
      if (++attempts.count > 30 || rooms.size >= 1024) return fail(ws, 'The relay is busy. Try again in a minute.', 'rate-limited')
      // Generate a unique short pairing code
      let code
      for (let i = 0; i < 20; i++) {
        code = shortCode()
        if (!pairingCodes.has(code)) break
      }
      const room = {
        id: token(12), invite: token(24), origin: reachable, keys: { host: digest(msg.key), guest: null }, sockets: { host: null, guest: null },
        owner: 'host', confirmed:false, code:randomBytes(3).toString('hex').toUpperCase(), epoch: 0, transfers: 0, edge: Object.hasOwn(opposite, msg.edge) ? msg.edge : 'right', entry: 'left', state: { ...rest }, pending: null, born: now, touched: now,
        pairingCode: code,
      }
      rooms.set(room.id, room)
      pairingCodes.set(code, room.id)
      return bind(room, 'host', ws)
    }
    const room = rooms.get(msg.id)
    if (!room) return fail(ws, 'This session has expired. Scan a fresh pairing code.', 'expired-session')
    if (msg.type === 'join') {
      if (matches(room.keys.guest, msg.key)) return bind(room, 'guest', ws)
      if (!room.invite || !matches(digest(room.invite), msg.invite)) return fail(ws, 'This pairing code has already been used or is invalid.', 'invite-used')
      room.keys.guest = digest(msg.key)
      room.invite = null
      if (room.pairingCode) { pairingCodes.delete(room.pairingCode); room.pairingCode = null }
      return bind(room, 'guest', ws)
    }
    if (msg.type !== 'resume' || !roles.includes(msg.role) || !matches(room.keys[msg.role], msg.key)) return fail(ws, 'This screen could not rejoin. Scan a fresh pairing code.', 'expired-session')
    bind(room, msg.role, ws)
  }
  wss.on('connection', (ws, req, origin) => {
    ws.pageOrigin = origin
    ws.lastBeat = Date.now()
    let windowAt = Date.now(), count = 0
    ws.on('error', () => ws.terminate())
    ws.on('message', (raw, binary) => {
      const now = Date.now()
      if (now - windowAt >= 1000) { count = 0; windowAt = now }
      if (binary || ++count > 160) return ws.close(1008)
      let msg
      try { msg = JSON.parse(raw.toString()) } catch { return ws.close(1003) }
      if (!msg || typeof msg !== 'object') return ws.close(1003)
      if (!ws.membership) return admit(ws, msg, origin, clientIp(req))
      const { room, role } = ws.membership
      const peer = other(role)
      if (msg.type === 'beat') {
        ws.lastBeat = now
        if (role === 'host' && room.invite) {
          const address = pairingOrigin(origin)
          if (room.origin !== address) {
            room.origin = address
            snapshot(room)
          }
        }
        return send(ws, { type: 'beat' })
      }
      if (msg.type === 'signal') {
        if(!room.confirmed)return
        if (!signalOK(msg.data)) return ws.close(1003)
        return send(room.sockets[peer], { type: 'signal', data: msg.data })
      }
      if (msg.type === 'leave') {
        if (role === 'host') return end(room, 'The host ended the session.')
        if (room.owner === 'guest')
          return end(room, 'The entity owner ended the session.')
        if (room.pending) cancel(room, 'cancelled', 'The receiving device left the session.')
        room.keys.guest = null
        room.confirmed=false;room.code=randomBytes(3).toString('hex').toUpperCase()
        room.origin = room.sockets.host ? pairingOrigin(room.sockets.host.pageOrigin) : null
        room.invite = token(24)
        room.sockets.guest = null
        room.epoch++
        ws.membership = null
        ws.close(1000)
        // Generate fresh pairing code
        let code
        for (let i = 0; i < 20; i++) {
          code = shortCode()
          if (!pairingCodes.has(code)) break
        }
        room.pairingCode = code
        pairingCodes.set(code, room.id)
        snapshot(room, 'restore')
        return
      }
      if(msg.type==='confirm-peer' && !room.confirmed && role==='host' && room.sockets.guest && msg.code===room.code){
        room.confirmed=true
        if (config.resolveIceServers && (!config.hasFreshIce || !config.hasFreshIce())) {
          Promise.all(
            roles.map(async member => {
              try { return [member, await config.resolveIceServers(room.id + '-' + member)] }
              catch { return [member, config.iceServers?.(room.id + '-' + member) || []] }
            }),
          ).then(entries => {
            if (!rooms.has(room.id)) return
            for (const [member, servers] of entries) send(room.sockets[member], { type: 'ice-config', servers })
            snapshot(room)
          })
          return
        }
        for(const member of roles)send(room.sockets[member],{type:'ice-config',servers:config.iceServers?.(room.id+'-'+member)||[]})
        return snapshot(room)
      }
      if(!room.confirmed && ['file-offer', 'entity-offer', 'entity-request'].includes(msg.type))
        return snapshot(room, 'rejected')
      if (msg.type === 'edge' && Object.hasOwn(opposite, msg.edge) && !room.pending) {
        room.edge = role === 'host' ? msg.edge : opposite[msg.edge]
        room.touched = now
        return snapshot(room)
      }
      if (msg.type === 'renew' && role === 'host' && !room.keys.guest && !room.pending) {
        if (room.pairingCode) pairingCodes.delete(room.pairingCode)
        let code
        for (let i = 0; i < 20; i++) {
          code = shortCode()
          if (!pairingCodes.has(code)) break
        }
        room.origin = pairingOrigin(origin)
        room.invite = token(24)
        room.pairingCode = code
        pairingCodes.set(code, room.id)
        room.touched = now
        return snapshot(room, 'renew')
      }
      if (msg.epoch !== room.epoch) return snapshot(room, ['file-offer', 'file-accept', 'file-complete', 'entity-offer', 'entity-request', 'entity-offer-response', 'entity-request-response'].includes(msg.type) ? 'rejected' : 'update')
      if (msg.type === 'file-cancel') {
        if (room.pending?.kind === 'file' && room.pending.id === msg.tx) cancel(room, 'cancelled', typeof msg.message === 'string' ? msg.message.slice(0, 180) : 'The transfer was cancelled.')
        return
      }
      if (msg.type === 'entity-cancel') {
        if (room.pending?.kind !== 'file' && room.pending?.id === msg.tx && room.pending.from === role)
          cancel(room, 'cancelled', 'The entity handoff was cancelled.')
        return
      }
      if (msg.type === 'entity-offer') {
        if (role !== room.owner || room.pending || !room.sockets[peer]) return snapshot(room, 'rejected')
        const state = readState(msg.state)
        if (!state || typeof msg.tx !== 'string' || !/^[\w-]{12,64}$/.test(msg.tx))
          return snapshot(room, 'rejected')
        room.pending = { kind: 'entity-offer', id: msg.tx, from: role, state, until: now + holdMs }
        room.state = state
        room.touched = now
        return snapshot(room, 'entity-offer')
      }
      if (msg.type === 'entity-request') {
        if (role === room.owner || room.pending || !room.sockets[room.owner]) return snapshot(room, 'rejected')
        if (typeof msg.tx !== 'string' || !/^[\w-]{12,64}$/.test(msg.tx))
          return snapshot(room, 'rejected')
        room.pending = { kind: 'entity-request', id: msg.tx, from: role, until: now + holdMs }
        room.touched = now
        return snapshot(room, 'entity-request')
      }
      if (msg.type === 'entity-offer-response') {
        const move = room.pending
        if (!move || move.kind !== 'entity-offer' || role === move.from || move.id !== msg.tx) return
        if (typeof msg.accepted !== 'boolean') return snapshot(room, 'rejected')
        if (now >= move.until) return cancel(room, 'restore', 'The entity offer expired before it was accepted.')
        if (msg.accepted !== true) return cancel(room, 'cancelled', 'The other device declined the entity.')
        return commitEntity(room, role, move.state)
      }
      if (msg.type === 'entity-request-response') {
        const move = room.pending
        if (!move || move.kind !== 'entity-request' || role !== room.owner || move.id !== msg.tx) return
        if (typeof msg.accepted !== 'boolean') return snapshot(room, 'rejected')
        if (now >= move.until) return cancel(room, 'restore', 'The entity request expired before it was answered.')
        if (msg.accepted !== true) return cancel(room, 'cancelled', 'The entity request was declined.')
        return commitEntity(room, move.from, room.state)
      }
      if (msg.type === 'file-accept') {
        const move = room.pending
        if (!move || move.kind !== 'file' || role === room.owner || move.id !== msg.tx || move.accepted) return
        if (now >= move.until) return cancel(room, 'restore', 'The receiver did not respond in time.')
        let resume = null
        if (msg.resumeFileIndex !== undefined || msg.resumeBytes !== undefined || msg.resumeSequence !== undefined) {
          const idx = msg.resumeFileIndex ?? 0
          const bytes = msg.resumeBytes ?? 0
          const seq = msg.resumeSequence ?? 0
          if (!Number.isSafeInteger(idx) || idx < 0 || idx >= move.files.length ||
              !Number.isSafeInteger(bytes) || bytes < 0 || bytes > move.files[idx].size ||
              !Number.isSafeInteger(seq) || seq < 0)
            return snapshot(room, 'rejected')
          let completed = 0
          for (let i = 0; i < idx; i++) completed += move.files[i].size
          move.received = completed + bytes
          resume = { resumeFileIndex: idx, resumeBytes: bytes, resumeSequence: seq }
        }
        move.accepted = true
        move.until = now + holdMs
        snapshot(room, 'accepted')
        return send(room.sockets[room.owner], { type: 'file-accepted', tx: move.id, epoch: room.epoch, ...(resume || {}) })
      }
      if (msg.type === 'file-progress') {
        const move=room.pending
        if (move?.kind === 'file' && now >= move.until)
          return cancel(room, 'restore', 'The transfer timed out before delivery was confirmed.')
        if(role!==room.owner && move?.kind==='file' && move.accepted && msg.tx===move.id && Number.isSafeInteger(msg.received) && msg.received>(move.received||0) && msg.received<=move.totalSize){
          move.received=msg.received;move.until=now+holdMs;room.touched=now
        }
        return
      }
      if (msg.type === 'file-complete') {
        const move = room.pending
        if (!move || move.kind !== 'file' || role === room.owner || move.id !== msg.tx || !move.accepted) return
        if (now >= move.until) return cancel(room, 'restore', 'The transfer timed out before delivery was confirmed.')
        room.owner = role
        room.entry = role === 'host' ? room.edge : opposite[room.edge]
        room.pending = null
        room.transfers++
        room.epoch++
        room.touched = now
        return snapshot(room, 'transfer')
      }
      if (room.owner !== role) return
      if (msg.type === 'file-offer' && (room.pending || !room.sockets[peer])) return snapshot(room, 'rejected')
      if (room.pending) return
      if (msg.type !== 'state' && msg.type !== 'file-offer') return
      const state = readState(msg.state)
      if (!state) return msg.type === 'file-offer' ? snapshot(room, 'rejected') : undefined
      if (state.interaction === 'grab' || msg.type === 'file-offer') room.touched = now
      room.state = state
      if (msg.type === 'state') return
      if (typeof msg.tx !== 'string' || !/^[\w-]{12,64}$/.test(msg.tx)) return snapshot(room, 'rejected')
      const batch = readBatch(msg, maxBatchBytes)
      if (!batch) return snapshot(room, 'rejected')
      room.pending = { kind: 'file', id: msg.tx, from: role, file: batch.files[0], files: batch.files, totalSize: batch.totalSize, state, accepted: false, until: now + holdMs }
      snapshot(room, 'offer')
      send(room.sockets[peer], { type: 'file-offer', tx: msg.tx, epoch: room.epoch, file: batch.files[0], files: batch.files, state })
    })
    ws.on('close', () => {
      if (!ws.membership) return
      const { room, role } = ws.membership
      if (room.sockets[role] !== ws) return
      room.sockets[role] = null
      if (room.pending) cancel(room, 'restore', 'The other device disconnected during the transfer.')
      else snapshot(room)
    })
  })
  const clock = setInterval(() => {
    const now = Date.now()
    for (const ws of wss.clients) if (now - ws.lastBeat > (ws.membership ? 15_000 : 6000)) ws.terminate()
    for (const [ip, attempts] of creationRates) if (now - attempts.since > 60_000) creationRates.delete(ip)
    for (const [ip, attempts] of joinRates) if (now - attempts.since > 60_000) joinRates.delete(ip)
    for (const room of rooms.values()) {
      if (now - room.touched > idleMs || now - room.born > lifetimeMs) { end(room, 'This temporary session has expired.'); continue }
      if (room.pending && room.pending.until <= now) cancel(room, 'restore', room.pending.accepted ? 'The transfer timed out.' : 'The receiver did not respond in time.')
      // Ownership is durable across reconnects. A temporary outage must never
      // silently grant the entity to the former owner or the non-owner peer.
    }
  }, tickMs)
  clock.unref()
  return () => {
    clearInterval(clock)
    server.off('upgrade', upgrade)
    for (const ws of wss.clients) ws.terminate()
    rooms.clear()
    pairingCodes.clear()
    creationRates.clear()
    joinRates.clear()
    wss.close()
  }
}
