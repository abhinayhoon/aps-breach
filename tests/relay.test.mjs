import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import http from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import WebSocket from 'ws'
import { attachRelay, normalizePublicOrigin, resolvePairingOrigin } from '../server/relay.mjs'

const key = () => randomBytes(24).toString('base64url')
const specimen = { x: .82, y: -.27, vx: 1.87, vy: -.4, angle: 1.15, spin: -.29, stretch: .52, fragment: .38, phase: 41.3, interaction: 'grab' }
const file = { id: key(), name: 'evidence.png', extension: 'PNG', type: 'image/png', size: 1_048_576, sha256: 'a'.repeat(64) }
const is = (type, condition = () => true) => message => message.type === type && condition(message)

test('public pairing origins compare canonically across trailing slashes and default ports', () => {
  assert.equal(normalizePublicOrigin('https://breach.example:443/'), 'https://breach.example')
  assert.equal(normalizePublicOrigin('http://breach.example:80/path'), 'http://breach.example')
  assert.throws(() => normalizePublicOrigin('ftp://breach.example'), /HTTP\(S\)/)
  assert.throws(() => normalizePublicOrigin('not-an-origin'), /absolute HTTP\(S\)/)
  assert.throws(() => normalizePublicOrigin('https://localhost:8080'), /localhost or loopback/)
  assert.throws(() => normalizePublicOrigin('http://127.0.0.1:8080'), /localhost or loopback/)
})

test('pairing origins never turn localhost HTTPS into an untrusted LAN-IP QR', () => {
  assert.equal(resolvePairingOrigin('http://localhost:5173', null, '192.168.1.20'), 'http://192.168.1.20:5173')
  assert.equal(resolvePairingOrigin('http://192.168.1.20:8090', null, '192.168.1.33'), 'http://192.168.1.33:8090')
  assert.equal(resolvePairingOrigin('http://192.168.1.20:8090', null, () => null), null)
  assert.equal(resolvePairingOrigin('https://localhost:5173', null, '192.168.1.20'), null)
  assert.equal(resolvePairingOrigin('https://localhost:5173', 'https://share.example', '192.168.1.20'), 'https://share.example')
})

async function fixture(t, config = {}) {
  const { joinByCode = false, ...relayConfig } = config
  const server = http.createServer()
  const stop = attachRelay(server, { tickMs: 10, publicOrigin: 'https://breach.example', ...relayConfig })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = `127.0.0.1:${server.address().port}`
  t.after(async () => { stop(); server.close(); await once(server, 'close') })
  async function client(auth) {
    const socket = new WebSocket(`ws://${host}/socket`, { origin: `http://${host}` })
    const inbox = [], listeners = new Set()
    socket.on('message', data => { inbox.push(JSON.parse(data)); for (const next of listeners) next() })
    await once(socket, 'open')
    const send = data => socket.send(JSON.stringify(data))
    function wait(check) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { listeners.delete(read); reject(Error('No matching relay message: ' + JSON.stringify(inbox))) }, 2300)
        function read() {
          const i = inbox.findIndex(check)
          if (i < 0) return
          clearTimeout(timer); listeners.delete(read); resolve(inbox.splice(i, 1)[0])
        }
        listeners.add(read); read()
      })
    }
    send(auth)
    return { socket, send, wait }
  }
  const hostKey = key(), guestKey = key()
  const a = await client({ type: 'create', key: hostKey })
  const created = await a.wait(is('snapshot'))
  const url = new URL(created.inviteUrl)
  assert.equal(url.origin, 'https://breach.example')
  const [id, invite] = new URLSearchParams(url.hash.slice(1)).get('join').split('.')
  const b = await client(joinByCode
    ? { type: 'join-code', code: created.pairingCode, key: guestKey }
    : { type: 'join', id, invite, key: guestKey })
  const awaiting=await a.wait(is('snapshot',s=>!!s.confirmation))
  assert.equal(awaiting.online,false)
  a.send({type:'confirm-peer',code:awaiting.confirmation})
  await a.wait(is('snapshot', s => s.online))
  await b.wait(is('snapshot', s => s.online))
  return { a, b, client, id, invite, pairingCode: created.pairingCode, hostKey, guestKey }
}

test('relay websocket origins are same-origin or explicitly trusted only', async t => {
  const server = http.createServer()
  const stop = attachRelay(server, {
    publicOrigin: 'https://share.example',
    allowedOrigins: ['https://app.example'],
    trustProxy: true,
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { stop(); server.close(); await once(server, 'close') })
  const url = `ws://127.0.0.1:${server.address().port}/socket`
  const rejected = new WebSocket(url, { origin: 'https://attacker.example' })
  await assert.rejects(once(rejected, 'open'))
  const trusted = new WebSocket(url, { origin: 'https://app.example' })
  await once(trusted, 'open')
  trusted.close()
  const publicOrigin = new WebSocket(url, { origin: 'https://share.example' })
  await once(publicOrigin, 'open')
  publicOrigin.close()
  const proxied = new WebSocket(url, { origin: 'https://tunnel.example', headers: { 'x-forwarded-host': 'tunnel.example' } })
  await once(proxied, 'open')
  proxied.close()
})

async function pass(from, to, epoch, state = specimen) {
  const tx = key()
  from.send({ type: 'file-offer', state, epoch, tx, file: { ...file, id: key() } })
  const offer = await to.wait(is('file-offer', o => o.tx === tx))
  to.send({ type: 'file-accept', epoch: offer.epoch, tx })
  await from.wait(is('file-accepted', o => o.tx === tx))
  to.send({ type: 'file-complete', epoch: offer.epoch, tx })
  return to.wait(is('snapshot', s => s.reason === 'transfer' && s.epoch === epoch + 1))
}

test('one-use pairing, aligned bidirectional transfer, state continuity and idempotent commit', async t => {
  const { a, b, id, invite, client } = await fixture(t)
  const third = await client({ type: 'join', id, invite, key: key() })
  assert.match((await third.wait(is('error'))).message, /already been used/)
  b.send({ type: 'edge', edge: 'bottom' })
  assert.equal((await a.wait(is('snapshot', s => s.edge === 'top'))).edge, 'top')
  const received = await pass(a, b, 0)
  assert.deepEqual(received.state, specimen)
  assert.equal(received.owner, 'guest')
  assert.equal(received.entry, 'bottom')
  assert.equal(received.pending, null)
  // Late retries from the original owner carry the superseded ownership epoch.
  a.send({ type: 'file-offer', epoch: 0, state: specimen, tx: key(), file: { ...file, id: key() } })
  const retry = await a.wait(is('snapshot', s => s.reason === 'rejected'))
  assert.equal(retry.transfers, 1)
  b.send({ type: 'file-complete', epoch: 0, tx: key() })
  const returned = await pass(b, a, 1, { ...specimen, spin: 3.23 })
  assert.equal(returned.owner, 'host')
  assert.equal(returned.state.spin, 3.23)
  assert.equal(returned.entry, 'top')
  assert.equal(returned.transfers, 2)
})

test('empty entity offers and peer-approved requests hand ownership over atomically', async t => {
  const { a, b } = await fixture(t)
  let tx = key()
  a.send({ type: 'entity-offer', state: specimen, tx, epoch: 0 })
  const [hostPending, guestPending] = await Promise.all([
    a.wait(is('snapshot', s => s.pendingKind === 'entity-offer')),
    b.wait(is('snapshot', s => s.pendingKind === 'entity-offer')),
  ])
  assert.equal(hostPending.owner, 'host')
  assert.equal(guestPending.owner, 'host')
  assert.equal(guestPending.pendingFrom, 'host')
  b.send({ type: 'entity-offer-response', tx, epoch: 0, accepted: true })
  const received = await b.wait(is('snapshot', s => s.reason === 'entity-transfer'))
  await a.wait(is('snapshot', s => s.reason === 'entity-transfer'))
  assert.equal(received.owner, 'guest')
  assert.deepEqual(received.state, specimen)
  assert.equal(received.transfers, 1)
  b.send({ type: 'entity-offer-response', tx, epoch: 0, accepted: true })
  const duplicate = await b.wait(is('snapshot', s => s.reason === 'rejected'))
  assert.equal(duplicate.owner, 'guest')
  assert.equal(duplicate.transfers, 1)
  await a.wait(is('snapshot', s => s.reason === 'rejected'))

  tx = key()
  b.send({ type: 'entity-offer', state: { ...specimen, spin: 3.23 }, tx, epoch: received.epoch })
  await a.wait(is('snapshot', s => s.pendingKind === 'entity-offer'))
  a.send({ type: 'entity-offer-response', tx, epoch: received.epoch, accepted: true })
  const returned = await a.wait(is('snapshot', s => s.reason === 'entity-transfer'))
  await b.wait(is('snapshot', s => s.reason === 'entity-transfer'))
  assert.equal(returned.owner, 'host')
  assert.equal(returned.state.spin, 3.23)

  tx = key()
  b.send({ type: 'entity-request', tx, epoch: returned.epoch })
  const request = await a.wait(is('snapshot', s => s.pendingKind === 'entity-request'))
  await b.wait(is('snapshot', s => s.pendingKind === 'entity-request'))
  assert.equal(request.owner, 'host')
  const conflict = key()
  a.send({ type: 'entity-offer', state: specimen, tx: conflict, epoch: returned.epoch })
  assert.equal((await a.wait(is('snapshot', s => s.reason === 'rejected'))).owner, 'host')
  a.send({ type: 'entity-request-response', tx, epoch: returned.epoch, accepted: false })
  const denied = await b.wait(is('entity-result', msg => msg.tx === tx))
  assert.match(denied.message, /declined/)
  const stillHost = await a.wait(is('snapshot', s => s.pending === null && s.owner === 'host'))
  assert.equal(stillHost.transfers, 2)

  tx = key()
  b.send({ type: 'entity-request', tx, epoch: stillHost.epoch })
  await a.wait(is('snapshot', s => s.pendingKind === 'entity-request'))
  await b.wait(is('snapshot', s => s.pendingKind === 'entity-request'))
  a.send({ type: 'entity-request-response', tx, epoch: stillHost.epoch, accepted: true })
  const granted = await b.wait(is('snapshot', s => s.reason === 'entity-transfer'))
  await a.wait(is('snapshot', s => s.reason === 'entity-transfer'))
  assert.equal(granted.owner, 'guest')
  assert.equal(granted.transfers, 3)
})

test('unacknowledged entity offers and requests expire without changing ownership', async t => {
  const { a, b } = await fixture(t, { holdMs: 35 })
  let tx = key()
  a.send({ type: 'entity-offer', state: specimen, tx, epoch: 0 })
  await b.wait(is('snapshot', s => s.pendingKind === 'entity-offer'))
  const expiredOffer = await a.wait(is('snapshot', s => s.reason === 'restore' && s.pending === null))
  assert.equal(expiredOffer.owner, 'host')
  assert.equal(expiredOffer.transfers, 0)

  tx = key()
  b.send({ type: 'entity-request', tx, epoch: expiredOffer.epoch })
  await a.wait(is('snapshot', s => s.pendingKind === 'entity-request'))
  const expiredRequest = await b.wait(is('snapshot', s => s.reason === 'restore' && s.pending === null))
  assert.equal(expiredRequest.owner, 'host')
  assert.equal(expiredRequest.transfers, 0)
})

test('paired screens can request a private-channel restart or non-destructive ICE restart through signaling', async t => {
  const { a, b } = await fixture(t)
  a.send({ type: 'signal', data: { restart: true } })
  assert.deepEqual((await b.wait(is('signal'))).data, { restart: true })
  b.send({ type: 'signal', data: { iceRestart: true } })
  assert.deepEqual((await a.wait(is('signal'))).data, { iceRestart: true })
})

test('multi-file batch offers validate combined size and forward resume offsets cleanly', async t => {
  const { a, b } = await fixture(t, { maxBatchBytes: 2_500_000 })
  const f1 = { ...file, id: key(), name: 'one.png', size: 1_000_000 }
  const f2 = { ...file, id: key(), name: 'two.png', size: 1_200_000 }
  const f3 = { ...file, id: key(), name: 'too-much.png', size: 500_000 }
  const txBad = key()
  a.send({ type: 'file-offer', state: specimen, epoch: 0, tx: txBad, file: f1, files: [f1, f2, f3] })
  assert.equal((await a.wait(is('snapshot', s => s.reason === 'rejected'))).transfers, 0)

  const tx = key()
  a.send({ type: 'file-offer', state: specimen, epoch: 0, tx, file: f1, files: [f1, f2] })
  const offer = await b.wait(is('file-offer', o => o.tx === tx))
  assert.equal(offer.files.length, 2)
  b.send({ type: 'file-accept', epoch: offer.epoch, tx, resumeFileIndex: 1, resumeBytes: 262_144, resumeSequence: 12 })
  const accepted = await a.wait(is('file-accepted', o => o.tx === tx))
  assert.equal(accepted.resumeFileIndex, 1)
  assert.equal(accepted.resumeBytes, 262_144)
  assert.equal(accepted.resumeSequence, 12)
  b.send({ type: 'file-progress', epoch: offer.epoch, tx, received: 1_800_000 })
  b.send({ type: 'file-complete', epoch: offer.epoch, tx })
  const done = await b.wait(is('snapshot', s => s.reason === 'transfer'))
  assert.equal(done.owner, 'guest')
  assert.equal(done.transfers, 1)
})

test('manual pairing codes join once and consume the invite', async t => {
  const { invite, pairingCode, id, client } = await fixture(t, { joinByCode: true })
  const replay = await client({ type: 'join-code', code: pairingCode, key: key() })
  const replayErr = await replay.wait(is('error'))
  assert.equal(replayErr.code, 'expired-session')
  const inviteReplay = await client({ type: 'join', id, invite, key: key() })
  const inviteErr = await inviteReplay.wait(is('error'))
  assert.equal(inviteErr.code, 'invite-used')
  for (let attempt = 0; attempt < 2; attempt++) {
    const invalid = await client({ type: 'join-code', code: '!!!!!!', key: key() })
    assert.equal((await invalid.wait(is('error'))).code, 'invalid-link')
  }
  for (let attempt = 0; attempt < 18; attempt++) {
    const expired = await client({ type: 'join-code', code: 'ABCDEF', key: key() })
    assert.equal((await expired.wait(is('error'))).code, 'expired-session')
  }
  const throttled = await client({ type: 'join-code', code: 'ABCDEF', key: key() })
  assert.equal((await throttled.wait(is('error'))).code, 'rate-limited')
})

test('host renew rotates QR invite/code cleanly and simultaneous conflicting moves reject safely', async t => {
  const server = http.createServer()
  let address = '192.168.1.20'
  const stop = attachRelay(server, { tickMs: 10, publicOrigin: null, lanAddress: () => address })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = `127.0.0.1:${server.address().port}`
  t.after(async () => { stop(); server.close(); await once(server, 'close') })
  const connect = async (auth) => {
    const socket = new WebSocket(`ws://${host}/socket`, { origin: `http://${host}` })
    const inbox = [], listeners = new Set()
    socket.on('message', data => { inbox.push(JSON.parse(data)); for (const next of listeners) next() })
    await once(socket, 'open')
    const wait = (check) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { listeners.delete(read); reject(Error('Timeout')) }, 2000)
      function read() { const i = inbox.findIndex(check); if (i < 0) return; clearTimeout(timer); listeners.delete(read); resolve(inbox.splice(i, 1)[0]) }
      listeners.add(read); read()
    })
    socket.send(JSON.stringify(auth))
    return { socket, send: d => socket.send(JSON.stringify(d)), wait }
  }
  const hostKey = key()
  let h = await connect({ type: 'create', key: hostKey })
  const s1 = await h.wait(is('snapshot', s => !!s.inviteUrl))
  assert.equal(new URL(s1.inviteUrl).hostname, address)
  address = null
  h.send({ type: 'beat' })
  await h.wait(is('snapshot', s => s.inviteUrl === null))
  address = '192.168.1.33'
  h.send({ type: 'beat' })
  const moved = new URL((await h.wait(is('snapshot', s => !!s.inviteUrl))).inviteUrl)
  assert.equal(moved.hostname, address)
  assert.equal(moved.hash, new URL(s1.inviteUrl).hash)
  h.socket.close()
  await once(h.socket, 'close')
  address = '192.168.1.34'
  h = await connect({ type: 'resume', id: s1.id, role: 'host', key: hostKey })
  const resumed = new URL((await h.wait(is('snapshot'))).inviteUrl)
  assert.equal(resumed.hostname, address)
  assert.equal(resumed.hash, moved.hash)
  h.send({ type: 'renew' })
  const s2 = await h.wait(is('snapshot', s => s.reason === 'renew'))
  assert.notEqual(new URL(s2.inviteUrl).hash, moved.hash)
  assert.equal(new URL(s2.inviteUrl).hostname, address)
  assert.notEqual(s2.pairingCode, s1.pairingCode)
  const stale = await connect({ type: 'join-code', code: s1.pairingCode, key: key() })
  assert.equal((await stale.wait(is('error'))).code, 'expired-session')
  const g = await connect({ type: 'join-code', code: s2.pairingCode, key: key() })
  const conf = await h.wait(is('snapshot', s => !!s.confirmation))
  h.send({ type: 'confirm-peer', code: conf.confirmation })
  await Promise.all([h.wait(is('snapshot', s => s.online)), g.wait(is('snapshot', s => s.online))])
  // Conflicting simultaneous offer & request on epoch 0: owner offer wins, request rejects without splitting state
  h.send({ type: 'file-offer', state: specimen, epoch: 0, tx: key(), file: { ...file, id: key() } })
  g.send({ type: 'entity-request', epoch: 0, tx: key() })
  const reqRejected = await g.wait(is('snapshot', s => s.reason === 'rejected'))
  assert.equal(reqRejected.owner, 'host')
})

test('an unacknowledged offer times out, rolls back and rejects late receipts', async t => {
  const { a, b } = await fixture(t, { holdMs: 35 })
  const tx = key()
  a.send({ type: 'file-offer', state: specimen, tx, epoch: 0, file: { ...file, id: key() } })
  await b.wait(is('file-offer'))
  const rollback = await a.wait(is('snapshot', s => s.reason === 'restore'))
  assert.equal(rollback.owner, 'host'); assert.equal(rollback.transfers, 0)
  b.send({ type: 'file-complete', tx, epoch: 0 })
  assert.equal((await pass(a, b, rollback.epoch)).transfers, 1)
})

test('interrupted transfer recovery never changes ownership behind the peer', async t => {
  const { a, b, id, guestKey, client } = await fixture(t)
  a.send({ type: 'file-offer', state: specimen, epoch: 0, tx: key(), file: { ...file, id: key() } })
  await b.wait(is('file-offer'))
  b.socket.terminate()
  const cancel = await a.wait(is('snapshot', s => s.reason === 'restore'))
  assert.equal(cancel.owner, 'host'); assert.equal(cancel.pending, null)
  const guestAuth = { type: 'resume', role: 'guest', id, key: guestKey }
  const restored = await client(guestAuth)
  assert.equal((await restored.wait(is('snapshot'))).owner, 'host')
  const received = await pass(a, restored, cancel.epoch)
  const last = { ...specimen, phase: 90, vx: -.67 }
  restored.send({ type: 'state', state: last, epoch: received.epoch })
  restored.socket.close()
  const offline = await a.wait(is('snapshot', s => !s.online && s.owner === 'guest'))
  assert.deepEqual(offline.state, last)
  await new Promise(resolve => setTimeout(resolve, 80))
  const oldOwner = await client(guestAuth)
  const authoritative = await oldOwner.wait(is('snapshot'))
  assert.equal(authoritative.owner, 'guest')
  assert.equal(authoritative.transfers, 1)
  assert.deepEqual(authoritative.state, last)
})

test('a guest leaving with ownership ends the session rather than returning it implicitly', async t => {
  const { a, b } = await fixture(t)
  const tx = key()
  a.send({ type: 'entity-offer', state: specimen, tx, epoch: 0 })
  await b.wait(is('snapshot', s => s.pendingKind === 'entity-offer'))
  b.send({ type: 'entity-offer-response', tx, epoch: 0, accepted: true })
  await b.wait(is('snapshot', s => s.reason === 'entity-transfer'))
  await a.wait(is('snapshot', s => s.reason === 'entity-transfer'))
  b.send({ type: 'leave' })
  assert.match((await a.wait(is('ended')).then(value => value.message)), /owner ended/)
})

test('guest leave rotates invitation and expiration invalidates resume credentials', async t => {
  const { a, b, id, invite, hostKey, client } = await fixture(t, { idleMs: 90 })
  b.send({ type: 'leave' })
  const refreshed = await a.wait(is('snapshot', s => s.inviteUrl))
  assert.ok(!refreshed.inviteUrl.includes(invite))
  await a.wait(is('ended'))
  const expired = await client({ type: 'resume', role: 'host', id, key: hostKey })
  assert.match((await expired.wait(is('error'))).message, /expired/)
})

test('ending a session permits a fresh session with a distinct pairing URL', async t => {
  const { a, id, invite, client } = await fixture(t)
  a.send({ type: 'leave' })
  await a.wait(is('ended'))
  const next = await client({ type: 'create', key: key() })
  const snapshot = await next.wait(is('snapshot', s => !!s.inviteUrl))
  const url = new URL(snapshot.inviteUrl)
  const nextJoin = new URLSearchParams(url.hash.slice(1)).get('join')
  assert.notEqual(snapshot.id, id)
  assert.notEqual(nextJoin.split('.')[1], invite)
})

test('async ICE resolution delivers TURN config before online confirmation and resumed welcome', async t => {
  let fresh = false
  let resolved = 0
  const { a, b, client, id, guestKey } = await fixture(t, {
    hasFreshIce: () => fresh,
    iceServers: tag => [{ urls: 'stun:stun.l.google.com:19302', tag }],
    resolveIceServers: async tag => {
      resolved++
      await new Promise(resolve => setTimeout(resolve, 15))
      fresh = true
      return [{ urls: 'turn:relay.example:3478?transport=tcp', username: tag }]
    },
  })
  assert.ok(resolved >= 1)
  const aIce = await a.wait(is('ice-config'))
  const bIce = await b.wait(is('ice-config'))
  assert.equal(aIce.servers[0].username, `${id}-host`)
  assert.equal(bIce.servers[0].username, `${id}-guest`)
  b.socket.close()
  await once(b.socket, 'close')
  await a.wait(is('snapshot', s => !s.online))
  fresh = false
  const beforeResume = resolved
  const b2 = await client({ type: 'resume', role: 'guest', id, key: guestKey })
  const welcomed = await b2.wait(is('welcome'))
  assert.equal(resolved, beforeResume + 1)
  assert.equal(welcomed.iceServers[0].urls, 'turn:relay.example:3478?transport=tcp')
  assert.equal(welcomed.iceServers[0].username, `${id}-guest`)
  await Promise.all([a.wait(is('snapshot', s => s.online)), b2.wait(is('snapshot', s => s.online))])
})
