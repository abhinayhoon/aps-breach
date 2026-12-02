import http from 'node:http'
import https from 'node:https'
import { existsSync, readFileSync, createReadStream } from 'node:fs'
import { configureIce } from './ice.mjs'
import { stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { attachRelay, lanAddress } from './relay.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const envPath = resolve(root, '.env')
if (existsSync(envPath)) {
  const parsed = parseEnv(readFileSync(envPath, 'utf8'))
  for (const [key, value] of Object.entries(parsed)) {
    if (!Object.hasOwn(process.env, key)) process.env[key] = value
  }
}
const production = process.argv.includes('--production') || process.env.NODE_ENV === 'production'
const portIndex = process.argv.indexOf('--port')
const port = Number((portIndex !== -1 && process.argv[portIndex + 1]) || process.env.PORT || (production ? 8080 : 5173))
const directory = resolve(root, 'dist')
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.mp4': 'video/mp4' }
const inferredPublicOrigin =
  process.env.PUBLIC_ORIGIN ||
  process.env.RENDER_EXTERNAL_URL ||
  (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '') ||
  (process.env.FLY_APP_NAME ? `https://${process.env.FLY_APP_NAME}.fly.dev` : '')
const trustProxy =
  process.env.TRUST_PROXY === '1' ||
  (process.env.TRUST_PROXY !== '0' &&
    Boolean(process.env.RENDER_EXTERNAL_URL || process.env.RAILWAY_PUBLIC_DOMAIN || process.env.FLY_APP_NAME))

/** Build the runtime configuration injected as window.__BREACH_RUNTIME__ */
function runtimeConfig(hasTurn) {
  const maxFileBytes = Math.min(100 * 1024 * 1024, Math.max(1, Number(process.env.MAX_FILE_BYTES) || 100 * 1024 * 1024))
  const maxBatchBytes = Math.min(500 * 1024 * 1024, Math.max(maxFileBytes, Number(process.env.MAX_BATCH_BYTES) || 300 * 1024 * 1024))
  // If SIGNAL_URL is set, the client uses it for the WebSocket relay
  // This decouples the signaling server from the static asset host
  const config = { maxFileBytes, maxBatchBytes, turnConfigured: hasTurn }
  if (process.env.SIGNAL_URL) config.signalUrl = process.env.SIGNAL_URL
  if (inferredPublicOrigin) config.publicOrigin = inferredPublicOrigin
  return JSON.stringify(config)
}

let vite
let iceAddress = lanAddress()
let ice = configureIce(iceAddress)
function currentIce() {
  if (process.env.LOCAL_TURN !== '0' && !process.env.TURN_URLS && !process.env.ICE_SERVERS && !ice.rstreamEnabled) {
    const address = lanAddress()
    if (address !== iceAddress) {
      ice.close()
      iceAddress = address
      ice = configureIce(address)
    }
  }
  return ice
}
const secure = Boolean(process.env.TLS_CERT || process.env.TLS_KEY)
const createServer = secure ? handler=>https.createServer({cert:readFileSync(process.env.TLS_CERT),key:readFileSync(process.env.TLS_KEY)},handler) : http.createServer
const httpServer = createServer(async (req, res) => {
  let host, pathname
  try {
    host = new URL(`http://${req.headers.host}`).host
    pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname)
  } catch { res.writeHead(400); res.end(); return }

  // Build a CSP that works for both same-origin and cross-origin signaling
  const connectSources = [`'self'`, `ws://${host}`, `wss://${host}`]
  if (trustProxy && req.headers['x-forwarded-host']) {
    try {
      const forwardedHost = new URL(`http://${String(req.headers['x-forwarded-host']).split(',')[0].trim()}`).host
      connectSources.push(`wss://${forwardedHost}`)
    } catch {}
  }
  if (process.env.SIGNAL_URL) {
    try {
      const signalUrl = new URL(process.env.SIGNAL_URL)
      connectSources.push(`ws://${signalUrl.host}`, `wss://${signalUrl.host}`)
    } catch {}
  }
  if (inferredPublicOrigin) {
    try {
      const pub = new URL(inferredPublicOrigin)
      connectSources.push(`ws://${pub.host}`, `wss://${pub.host}`)
    } catch {}
  }

  const analyticsEndpoints = 'https://www.googletagmanager.com https://*.google-analytics.com https://analytics.google.com'
  const csp = production && pathname === '/analytics.html'
    ? `default-src 'none'; script-src 'self' https://www.googletagmanager.com; connect-src ${analyticsEndpoints}; img-src ${analyticsEndpoints}; base-uri 'none'; frame-ancestors 'self'`
    : `connect-src ${connectSources.join(' ')}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`
  res.setHeader('Content-Security-Policy', csp)
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), accelerometer=(self), gyroscope=(self), magnetometer=(self)')
  if (secure || (trustProxy && req.headers['x-forwarded-proto'] === 'https')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
  if (pathname === '/health') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ status: 'ok', turnConfigured: currentIce().hasTurn })); return }
  if (pathname === '/runtime-config.js') { res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' }); res.end('window.__BREACH_RUNTIME__=' + runtimeConfig(currentIce().hasTurn) + ';'); return }
  if (vite) { vite.middlewares(req, res); return }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return }
  let path
  try {
    path = resolve(directory, `.${pathname === '/' ? '/index.html' : pathname}`)
    if (!path.startsWith(directory + sep) || !(await stat(path)).isFile()) throw Error()
  } catch { res.writeHead(404); res.end('Not found'); return }
  res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream', 'Cache-Control': path.startsWith(resolve(directory, 'assets') + sep) ? 'public, max-age=31536000, immutable' : 'no-cache' })
  if (req.method === 'HEAD') res.end()
  else createReadStream(path).on('error', () => res.destroy()).pipe(res)
})
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean)
const maxBatchBytes = Math.min(500 * 1024 * 1024, Math.max(100 * 1024 * 1024, Number(process.env.MAX_BATCH_BYTES) || 300 * 1024 * 1024))
const detachRelay = attachRelay(httpServer, {
  iceServers: id => currentIce().servers(id),
  resolveIceServers: id => currentIce().resolveServers(id),
  hasFreshIce: () => currentIce().hasFreshIce(),
  publicOrigin: inferredPublicOrigin || undefined,
  allowedOrigins,
  maxBatchBytes,
  trustProxy,
})
process.on('exit', () => ice.close())
await ice.warm?.()
if (!production) {
  const { createServer } = await import('vite')
  vite = await createServer({ root, server: { middlewareMode: true, hmr: { server: httpServer } }, appType: 'spa' })
}
httpServer.listen(port, '0.0.0.0', () => {
  const address = lanAddress()
  const protocol=secure?'https':'http'
  console.log(`BREACH is available at ${protocol}://localhost:${port}${address ? ` and ${protocol}://${address}:${port}` : ''}`)
  if (inferredPublicOrigin) console.log(`Public origin: ${inferredPublicOrigin}`)
  if (process.env.SIGNAL_URL) console.log(`Signal URL: ${process.env.SIGNAL_URL}`)
  if (process.env.TURN_URLS) console.log(`TURN configured: ${process.env.TURN_URLS}`)
  if (ice.rstreamEnabled) console.log(`RStream TURN: ${ice.hasTurn ? 'ready (global relay active)' : 'unavailable (will retry on peer connect)'}`)
})
async function shutdown() { detachRelay(); ice.close(); await vite?.close(); httpServer.close(() => process.exit(0)) }
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
