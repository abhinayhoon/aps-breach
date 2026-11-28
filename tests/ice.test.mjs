import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { configureIce, localTurnConfig, localTurnUrls } from '../server/ice.mjs'

const keys = [
  'ICE_SERVERS',
  'TURN_URLS',
  'TURN_SECRET',
  'TURN_TRANSPORTS',
  'LOCAL_TURN',
  'RSTREAM_PROJECT_ENDPOINT',
  'RSTREAM_AUTHENTICATION_TOKEN',
  'RSTREAM_TURN',
  'RSTREAM_TURN_TTL',
]

async function withEnv(values, run) {
  const before = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  for (const key of keys) delete process.env[key]
  Object.assign(process.env, values)
  try { return await run() } finally {
    for (const key of keys) {
      if (before[key] === undefined) delete process.env[key]
      else process.env[key] = before[key]
    }
  }
}

test('external TURN uses expiring HMAC credentials and retains STUN fallback', () => withEnv({
  TURN_URLS: 'turns:turn.example:443?transport=tcp',
  TURN_SECRET: 'private-test-secret',
  LOCAL_TURN: '0',
}, () => {
  const ice = configureIce(null)
  try {
    const servers = ice.servers('room-role')
    assert.ok(servers.some(server => server.urls === 'stun:stun.l.google.com:19302'))
    const turn = servers.find(server => Array.isArray(server.urls))
    assert.deepEqual(turn.urls, ['turns:turn.example:443?transport=tcp'])
    const [expires, role] = turn.username.split(':')
    assert.equal(role, 'room-role')
    assert.ok(Number(expires) > Math.floor(Date.now() / 1000))
    assert.equal(turn.credential, createHmac('sha1', 'private-test-secret').update(turn.username).digest('base64'))
  } finally { ice.close() }
}))

test('local TURN allows remote peer addresses, TLS listeners, and public NAT mapping', () => {
  const config = localTurnConfig('10.0.0.4', 3478, 'secret', '198.51.100.8', { port: 5349, cert: '/etc/ssl/cert.pem', key: '/etc/ssl/key.pem' })
  assert.deepEqual(localTurnUrls('10.0.0.4', 3478, ['udp', 'tcp'], '198.51.100.8', 5349), [
    'turn:198.51.100.8:3478?transport=udp',
    'turn:198.51.100.8:3478?transport=tcp',
    'turns:198.51.100.8:5349?transport=tcp',
  ])
  assert.match(config, /external-ip=198\.51\.100\.8\/10\.0\.0\.4/)
  assert.match(config, /tls-listening-port=5349/)
  assert.match(config, /no-loopback-peers/)
  assert.match(config, /no-multicast-peers/)
  assert.doesNotMatch(config, /allowed-peer-ip|denied-peer-ip/)
})

test('hasTurn reflects external TURN availability without exposing secrets', () => withEnv({
  LOCAL_TURN: '0',
}, () => {
  const stunOnly = configureIce(null)
  assert.equal(stunOnly.hasTurn, false)
  stunOnly.close()
}))

test('local TURN transport settings reject unsupported values', () => withEnv({
  TURN_TRANSPORTS: 'udp,tls',
}, () => {
  assert.throws(() => configureIce(null), /udp and\/or tcp/)
}))

test('managed RStream TURN deduplicates credential fetches and honors opt-out', async () => {
  await withEnv({
    RSTREAM_PROJECT_ENDPOINT: 'endpoint-1',
    RSTREAM_AUTHENTICATION_TOKEN: 'secret-token-value',
    LOCAL_TURN: '0',
  }, async () => {
    let calls = 0
    const ice = configureIce(null, {
      fetchTurnCredentials: async (opts) => {
        calls++
        assert.equal(opts.projectEndpoint, 'endpoint-1')
        assert.equal(opts.credentials.token, 'secret-token-value')
        assert.equal(opts.ttlSeconds, 3600)
        return {
          urls: [
            'turn:relay.example:3478?transport=udp',
            'turns:relay.example:5349?transport=tcp',
          ],
          username: 'u-1',
          credential: 'c-1',
          ttl: 600,
        }
      },
    })
    try {
      assert.equal(ice.rstreamEnabled, true)
      assert.equal(ice.hasTurn, false)
      assert.equal(ice.hasFreshIce(), false)
      const [hostIce, guestIce] = await Promise.all([
        ice.resolveServers('room-host'),
        ice.resolveServers('room-guest'),
      ])
      assert.equal(calls, 1)
      assert.equal(ice.hasTurn, true)
      assert.equal(ice.hasFreshIce(), true)
      assert.ok(hostIce.some(s => s.urls === 'stun:stun.l.google.com:19302'))
      assert.ok(guestIce.some(s => s.username === 'u-1' && s.credential === 'c-1'))
      assert.ok(ice.servers('room-host').some(s => s.username === 'u-1'))
    } finally {
      ice.close()
    }
  })

  await withEnv({
    RSTREAM_PROJECT_ENDPOINT: 'endpoint-1',
    RSTREAM_AUTHENTICATION_TOKEN: 'secret-token-value',
    RSTREAM_TURN: '0',
    LOCAL_TURN: '0',
  }, async () => {
    let called = false
    const ice = configureIce(null, {
      fetchTurnCredentials: async () => {
        called = true
        return null
      },
    })
    try {
      assert.equal(ice.rstreamEnabled, false)
      assert.equal(ice.hasTurn, false)
      assert.equal(await ice.warm(), false)
      assert.equal(called, false)
    } finally {
      ice.close()
    }
  })
})
