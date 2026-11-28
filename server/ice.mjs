import { createHmac, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isIPv4 } from 'node:net'
import { createTURNCredentials } from '@rstreamlabs/tunnels'

/**
 * ICE configuration for BREACH global connectivity.
 *
 * Priority order:
 *  1. ICE_SERVERS env (explicit JSON array — full control)
 *  2. TURN_URLS + TURN_SECRET (external coturn with HMAC auth)
 *  3. RSTREAM_PROJECT_ENDPOINT + RSTREAM_AUTHENTICATION_TOKEN (managed global TURN)
 *  4. Local coturn auto-spawn (LAN fallback when available)
 *
 * Multiple free STUN servers are always included for broad NAT traversal.
 */

const FREE_STUN_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun3.l.google.com:19302' },
  { urls: 'stun:stun4.l.google.com:19302' },
]

// Credential lifetime in seconds (2 hours, matching coturn default)
const CREDENTIAL_TTL = 7200

export function localTurnConfig(address, port, secret, externalIp, tls) {
  return [
    'realm=breach.local',
    'use-auth-secret',
    'static-auth-secret=' + secret,
    'listening-ip=' + address,
    'relay-ip=' + address,
    'listening-port=' + port,
    ...(tls?.port && tls?.cert && tls?.key ? [
      'tls-listening-port=' + tls.port,
      'cert=' + tls.cert,
      'pkey=' + tls.key,
    ] : []),
    'min-port=49160',
    'max-port=49259',
    'total-quota=64',
    'user-quota=4',
    'no-cli',
    'no-tcp-relay',
    'no-loopback-peers',
    'no-multicast-peers',
    'fingerprint',
    ...(externalIp ? ['external-ip=' + externalIp + '/' + address] : []),
    'pidfile=',
    'log-file=stdout',
    'no-stdout-log',
  ].join('\n')
}

export function localTurnUrls(address, port, transports, externalIp, tlsPort) {
  const advertisedAddress = externalIp || address
  const result = transports.map(
    transport => `turn:${advertisedAddress}:${port}?transport=${transport}`,
  )
  if (tlsPort) result.push(`turns:${advertisedAddress}:${tlsPort}?transport=tcp`)
  return result
}

export function configureIce(address, options = {}) {
  const configured = JSON.parse(process.env.ICE_SERVERS || '[]')
  if (!Array.isArray(configured))
    throw Error('ICE_SERVERS must be a JSON array')

  // External TURN: TURN_URLS is a comma-separated list of turn: or turns: URIs.
  // TURN_SECRET is the shared secret for HMAC-SHA1 credential generation.
  let urls = process.env.TURN_URLS?.split(',').map((url) => url.trim()).filter(Boolean)
  let secret = process.env.TURN_SECRET
  let child,
    cleanup = () => {}

  if (urls?.length && !secret) throw Error('TURN_URLS requires TURN_SECRET')

  const rstreamEndpoint = process.env.RSTREAM_PROJECT_ENDPOINT?.trim()
  const rstreamToken = process.env.RSTREAM_AUTHENTICATION_TOKEN?.trim()
  const rstreamDisabled = process.env.RSTREAM_TURN === '0'
  if (!rstreamDisabled && Boolean(rstreamEndpoint) !== Boolean(rstreamToken))
    console.warn('Ignoring partial RStream config: both RSTREAM_PROJECT_ENDPOINT and RSTREAM_AUTHENTICATION_TOKEN are required.')
  const rstreamEnabled = Boolean(
    !configured.length && !urls?.length && !rstreamDisabled && rstreamEndpoint && rstreamToken,
  )
  const fetchRstreamTurn = options.fetchTurnCredentials || createTURNCredentials
  let rstreamEntry = null
  let inFlight = null
  let refreshTimer = null
  let closed = false

  function hasValidRstream(marginMs = 15_000) {
    return Boolean(rstreamEntry && Date.now() < rstreamEntry.expiresAt - marginMs)
  }

  function scheduleRstreamRefresh(delayMs) {
    clearTimeout(refreshTimer)
    if (!rstreamEnabled || closed) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      refreshRstream(true).catch(() => {})
    }, Math.max(5_000, delayMs))
    refreshTimer.unref?.()
  }

  async function refreshRstream(force = false) {
    if (!rstreamEnabled || closed) return null
    if (!force && hasValidRstream() && Date.now() < rstreamEntry.refreshAt)
      return rstreamEntry.server
    if (inFlight) return inFlight
    inFlight = (async () => {
      try {
        const requestedTtl = Math.min(
          3600,
          Math.max(60, Math.floor(Number(process.env.RSTREAM_TURN_TTL) || 3600)),
        )
        const res = await fetchRstreamTurn({
          credentials: { token: rstreamToken },
          projectEndpoint: rstreamEndpoint,
          ttlSeconds: requestedTtl,
          requestTimeoutMilliseconds: 4000,
        })
        if (closed) return null
        if (!res || !Array.isArray(res.urls) || !res.urls.length || !res.username || !res.credential)
          throw new Error('Incomplete TURN credentials returned by RStream')
        const ttlMs = (Number(res.ttl) || requestedTtl) * 1000
        const now = Date.now()
        rstreamEntry = {
          server: {
            urls: res.urls,
            username: res.username,
            credential: res.credential,
          },
          expiresAt: now + ttlMs,
          refreshAt: now + Math.max(10_000, Math.floor(ttlMs * 0.5)),
        }
        scheduleRstreamRefresh(rstreamEntry.refreshAt - now)
        return rstreamEntry.server
      } catch (err) {
        console.warn(`RStream TURN unavailable: ${err instanceof Error ? err.message : 'request failed'}`)
        return hasValidRstream(5_000) ? rstreamEntry.server : null
      } finally {
        inFlight = null
      }
    })()
    return inFlight
  }

  // Parse TURN_TRANSPORTS: which transports to advertise (default: udp,tcp,tls)
  const transports = [...new Set((process.env.TURN_TRANSPORTS || 'udp,tcp').split(',').map(t => t.trim()).filter(Boolean))]
  if (transports.some(transport => !['udp', 'tcp'].includes(transport)))
    throw Error('TURN_TRANSPORTS must contain only udp and/or tcp.')

  // Auto-spawn local coturn when no external or RStream TURN is configured and no ICE_SERVERS override
  if (
    (!urls || !urls.length) &&
    !configured.length &&
    !rstreamEnabled &&
    address &&
    isIPv4(address) &&
    process.env.LOCAL_TURN !== '0'
  ) {
    const port = Number(process.env.TURN_PORT || 3478)
    if (!Number.isInteger(port) || port < 1024 || port > 65535)
      throw Error('Invalid TURN_PORT')
    const tlsPortRaw = process.env.TURN_TLS_PORT
    const tlsCert = process.env.TURN_CERT
    const tlsKey = process.env.TURN_KEY
    let tls = null
    if (tlsPortRaw || tlsCert || tlsKey) {
      const tlsPort = Number(tlsPortRaw || 5349)
      if (!Number.isInteger(tlsPort) || tlsPort < 1 || tlsPort > 65535)
        throw Error('Invalid TURN_TLS_PORT')
      if (!tlsCert || !tlsKey)
        throw Error('TURN_TLS_PORT requires TURN_CERT and TURN_KEY')
      tls = { port: tlsPort, cert: tlsCert, key: tlsKey }
    }
    const externalIp = process.env.TURN_EXTERNAL_IP
    if (externalIp && !isIPv4(externalIp))
      throw Error('TURN_EXTERNAL_IP must be a public IPv4 address.')
    const dir = mkdtempSync(join(tmpdir(), 'breach-turn-')),
      config = join(dir, 'turn.conf')
    secret = randomBytes(32).toString('hex')
    urls = localTurnUrls(address, port, transports, externalIp, tls?.port)
    writeFileSync(config, localTurnConfig(address, port, secret, externalIp, tls), { mode: 0o600 })
    child = spawn('turnserver', ['-c', config], { stdio: 'ignore' })
    let cleaned = false
    cleanup = () => {
      if (!cleaned) {
        cleaned = true
        try { unlinkSync(config) } catch {}
        try { rmdirSync(dir) } catch {}
      }
    }
    const unavailable = () => {
      urls = undefined
      cleanup()
      console.warn(
        'Local TURN stopped or unavailable. Install coturn or configure TURN_URLS + TURN_SECRET for relay connectivity.',
      )
    }
    child.once('error', unavailable)
    child.once('exit', unavailable)
  }

  return {
    get rstreamEnabled() {
      return rstreamEnabled
    },
    get hasTurn() {
      return Boolean(
        (urls?.length && secret) ||
        hasValidRstream(5_000) ||
        configured.some((entry) => {
          const list = Array.isArray(entry?.urls) ? entry.urls : [entry?.urls]
          return list.some((u) => typeof u === 'string' && /^turns?:/i.test(u))
        }),
      )
    },
    hasFreshIce() {
      return !rstreamEnabled || hasValidRstream(15_000)
    },
    servers(id) {
      // Always include free STUN servers for broad NAT traversal
      const servers = [...FREE_STUN_SERVERS, ...configured]
      if (urls?.length && secret) {
        const expiry = Math.floor(Date.now() / 1000) + CREDENTIAL_TTL
        const username = expiry + ':' + id
        const credential = createHmac('sha1', secret)
          .update(username)
          .digest('base64')
        servers.push({ urls, username, credential })
      } else if (hasValidRstream(5_000)) {
        servers.push(rstreamEntry.server)
        if (Date.now() >= rstreamEntry.refreshAt) refreshRstream(true).catch(() => {})
      }
      return servers
    },
    async resolveServers(id) {
      if (rstreamEnabled && (!hasValidRstream(15_000) || Date.now() >= rstreamEntry.refreshAt))
        await refreshRstream(!hasValidRstream(15_000))
      return this.servers(id)
    },
    async warm() {
      if (rstreamEnabled) await refreshRstream()
      return this.hasTurn
    },
    close() {
      closed = true
      clearTimeout(refreshTimer)
      refreshTimer = null
      child?.kill()
      cleanup()
    },
  }
}
