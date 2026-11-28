// Temporary live public-internet HTTPS + WSS + QR verification over cloudflared edge TLS.
// Uses a disposable quick-tunnel solely to prove public QR generation, TLS serving, WSS upgrade, and WebRTC pairing.
import { Resolver } from 'node:dns/promises'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { chromium, devices } from 'playwright'
import { PNG } from 'pngjs'
import jsQR from 'jsqr'

async function unusedPort() {
  const probe = createServer()
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve) })
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()))
  return port
}

let server, tunnel, browser
async function startTestTunnel() {
  const port = await unusedPort()
  const turnPort = await unusedPort()
  tunnel = spawn('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${port}`, '--protocol', 'http2', '--no-autoupdate'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let registered = false
  const tunnelUrl = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('cloudflared timed out providing URL')), 30_000)
    let url = null
    const onData = (chunk) => {
      const text = chunk.toString()
      const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(text)
      if (m) url = m[0]
      if (/Registered tunnel connection/.test(text)) registered = true
      if (url && registered) { clearTimeout(timeout); resolve(url) }
    }
    tunnel.stdout.on('data', onData)
    tunnel.stderr.on('data', onData)
    tunnel.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`cloudflared exited (${code})`)) })
  })

  const signalUrl = tunnelUrl.replace(/^https:/, 'wss:')
  server = spawn(process.execPath, ['server/index.mjs', '--production', '--port', String(port)], {
    env: {
      ...process.env,
      PUBLIC_ORIGIN: tunnelUrl,
      SIGNAL_URL: signalUrl,
      TRUST_PROXY: '1',
      TURN_PORT: String(turnPort),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  await Promise.race([
    once(server.stdout, 'data'),
    once(server, 'exit').then(() => { throw new Error('Production server exited') }),
  ])

  return tunnelUrl
}

try {
  const tunnelUrl = process.env.QA_PUBLIC_ORIGIN || await startTestTunnel()
  // Wait for Cloudflare DNS propagation on 1.1.1.1 before calling fetch() to avoid OS NXDOMAIN negative caching
  const resolver = new Resolver()
  resolver.setServers(['1.1.1.1'])
  const hostName = new URL(tunnelUrl).hostname
  for (let i = 0; i < 20; i++) {
    try {
      const ips = await resolver.resolve4(hostName)
      if (ips.length) break
    } catch {}
    await new Promise(r => setTimeout(r, 1000))
  }
  await new Promise(r => setTimeout(r, 1500))

  let health = null, lastErr = ''
  for (let i = 0; i < 15; i++) {
    try {
      const res = await fetch(`${tunnelUrl}/health`, { signal: AbortSignal.timeout(5000) })
      if (res.ok) { health = await res.json(); break }
      lastErr = `HTTP ${res.status}`
    } catch (e) {
      lastErr = String(e?.cause?.code || e?.message || e)
    }
    await new Promise(r => setTimeout(r, 1500))
  }
  assert.equal(health?.status, 'ok', `Public URL ${tunnelUrl}/health did not respond cleanly (${lastErr})`)
  const runtimeJs = await fetch(`${tunnelUrl}/runtime-config.js`).then(r => r.text())
  assert.ok(runtimeJs.includes('window.__BREACH_RUNTIME__='))
  if (!process.env.QA_PUBLIC_ORIGIN) assert.ok(runtimeJs.includes(tunnelUrl))

  const chrome = process.env.PLAYWRIGHT_CHANNEL
  browser = await chromium.launch({
    ...(chrome ? { channel: chrome } : process.platform === 'darwin' ? { channel: 'chrome' } : {}),
  })
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
  const mobile = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1, reducedMotion: 'reduce' })
  if (process.env.QA_FORCE_RELAY === '1') {
    for (const context of [desktop, mobile]) await context.addInitScript(() => {
      const Peer = RTCPeerConnection
      window.RTCPeerConnection = class extends Peer {
        constructor(config) {
          super({ ...config, iceTransportPolicy: 'relay' })
          window.qaPeer = this
        }
      }
    })
  }
  const host = await desktop.newPage(), guest = await mobile.newPage(), errors = []
  for (const page of [host, guest]) page.on('pageerror', e => errors.push(e.message))

  await host.goto(tunnelUrl)
  await host.locator('#connect').click()
  await host.waitForFunction(() => document.getElementById('qr')?.width === 244, null, { timeout: 20_000 })
  await host.locator('.qr-scope[data-scope="public"]').waitFor({ timeout: 10_000 })
  const png = PNG.sync.read(await host.locator('#qr').screenshot())
  const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height)
  assert(decoded && decoded.data.startsWith(tunnelUrl + '/#join='), 'Expected QR for the public HTTPS origin')
  const qrOrigin = new URL(decoded.data)
  assert.equal(qrOrigin.protocol, 'https:')
  assert(!['localhost', '127.0.0.1'].includes(qrOrigin.hostname))

  await guest.goto(decoded.data)
  await host.locator('#confirm-peer').waitFor({ timeout: 25_000 })
  await host.locator('#confirm-peer').click()
  await Promise.all([host, guest].map(p => p.getByText('DEVICES LINKED', { exact: true }).waitFor({ timeout: 20_000 })))
  await host.keyboard.press('Escape')
  await host.locator('#hint-extra').filter({ hasText: /private path/i }).waitFor({ timeout: 25_000 })

  const payload = Buffer.alloc(512 * 1024)
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 13 + 7) % 251
  const chooser = host.waitForEvent('filechooser')
  await host.locator('#choose-file').click()
  await (await chooser).setFiles({ name: 'public-https-proof.bin', mimeType: 'application/octet-stream', buffer: payload })
  await host.locator('#artifact-state').filter({ hasText: 'CONTAINED' }).waitFor({ timeout: 20_000 })

  const box = await host.locator('#entity').boundingBox()
  await host.mouse.move(box.x + box.width * 0.02, box.y + box.height / 2)
  await host.mouse.down()
  await host.mouse.move(box.x + box.width * 0.98, box.y + box.height / 2, { steps: 10 })
  await host.mouse.up()

  await guest.getByRole('heading', { name: 'Incoming file' }).waitFor({ timeout: 20_000 })
  await guest.getByRole('button', { name: 'Accept file' }).click()
  await guest.locator('#artifact-state').filter({ hasText: 'INTEGRITY VERIFIED' }).waitFor({ timeout: 30_000 })
  const dlPromise = guest.waitForEvent('download')
  await guest.locator('#download-file').click()
  const chunks = []
  for await (const chunk of await (await dlPromise).createReadStream()) chunks.push(chunk)
  assert.equal(
    createHash('sha256').update(Buffer.concat(chunks)).digest('hex'),
    createHash('sha256').update(payload).digest('hex'),
  )
  assert.deepEqual(errors, [])
  if (process.env.QA_FORCE_RELAY === '1') {
    for (const page of [host, guest]) {
      const candidate = await page.evaluate(async () => {
        const stats = await window.qaPeer.getStats()
        const transport = [...stats.values()].find(item => item.type === 'transport' && item.selectedCandidatePairId)
        const pair = stats.get(transport?.selectedCandidatePairId)
        const local = stats.get(pair?.localCandidateId)
        return { type: local?.candidateType, address: local?.address }
      })
      assert.equal(candidate.type, 'relay')
      assert.ok(candidate.address && !/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|::1$|f[cd]|fe[89ab])/i.test(candidate.address), 'Expected a public TURN relay address')
    }
  }
  console.log('PASS public HTTPS/WSS QR and SHA-256 download', tunnelUrl)
} finally {
  await browser?.close()
  server?.kill('SIGTERM')
  tunnel?.kill('SIGTERM')
}
