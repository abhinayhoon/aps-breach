import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { chromium } from 'playwright'

const probe = createServer()
await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve))
const { port } = probe.address()
await new Promise((resolve) => probe.close(resolve))

const site = 'https://breach.abhinayps.me'
const local = 'http://127.0.0.1:' + port
const server = spawn(process.execPath, ['server/index.mjs', '--production', '--port', String(port)], {
  env: { ...process.env, LOCAL_TURN: '0', RSTREAM_TURN: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
try {
  await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw Error('BREACH server exited') })])
  browser = await chromium.launch()
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' })
  const tagRequests = []
  await context.route(site + '/**', async (route) => {
    const url = new URL(route.request().url())
    await route.fulfill({ response: await route.fetch({ url: local + url.pathname + url.search }) })
  })
  await context.route('https://www.googletagmanager.com/**', (route) => {
    tagRequests.push(route.request().url())
    return route.fulfill({ contentType: 'text/javascript', body: '/* Observe the Google tag commands without sending test traffic. */' })
  })

  const page = await context.newPage()
  await page.goto(local)
  assert.equal(await page.locator('#analytics-settings').isVisible(), false)
  assert.deepEqual(tagRequests, [])

  await page.goto(site + '/?secret=qa-query#join=qa-invite')
  await page.locator('[data-analytics-choice=decline]').click()
  await page.reload()
  await page.locator('#analytics-settings').waitFor()
  assert.equal(await page.locator('#analytics-consent').isVisible(), false)
  assert.deepEqual(tagRequests, [])

  await page.locator('#analytics-settings').click()
  await page.locator('[data-analytics-choice=allow]').click()
  const frame = await (await page.waitForSelector('iframe[src="/analytics.html"]', { state: 'attached' })).contentFrame()
  await frame.waitForFunction(() => window.dataLayer?.some((entry) => entry[1] === 'page_view'))

  await page.locator('#open-manual').click()
  for (let i = 0; i < 4; i++) await page.locator('#manual-next').click()
  await page.locator('#manual-replay').click()
  await page.locator('#manual-close').click()
  await page.evaluate(() => { location.hash = '#join=qa-new-invalid-invite' })
  await frame.waitForFunction(() => window.dataLayer.some((entry) => entry[1] === 'pairing_failed'))

  const records = await frame.evaluate(() => ({
    url: location.href, referrer: document.referrer,
    commands: window.dataLayer.map((entry) => Array.from(entry)),
  }))
  assert.equal(records.url, site + '/analytics.html')
  assert.equal(records.referrer, '')
  assert.equal(JSON.stringify(records).includes('qa-'), false)
  assert.deepEqual(tagRequests, ['https://www.googletagmanager.com/gtag/js?id=G-PD12V9RCVC'])
  const config = records.commands.find(([command]) => command === 'config')
  assert.equal(config[1], 'G-PD12V9RCVC')
  assert.equal(config[2].send_page_view, false)
  assert.equal(config[2].allow_google_signals, false)
  assert.equal(config[2].allow_ad_personalization_signals, false)
  const events = records.commands.filter(([command]) => command === 'event')
  assert.deepEqual(events.map(([, name]) => name), [
    'page_view', 'tutorial_opened', 'tutorial_completed', 'pairing_started', 'pairing_failed',
  ])
  for (const event of events) {
    assert.deepEqual(event[2], { page_location: site + '/', page_title: 'BREACH / TRANSFER', page_referrer: '', send_to: 'G-PD12V9RCVC' })
  }

  const other = await context.newPage()
  await other.goto(site)
  await other.waitForSelector('iframe[src="/analytics.html"]', { state: 'attached' })
  await page.locator('#analytics-settings').click()
  await page.locator('[data-analytics-choice=decline]').click()
  for (const tab of [page, other]) {
    await tab.locator('iframe[src="/analytics.html"]').waitFor({ state: 'detached' })
  }

  console.log('Passed GA4 consent, production gating, sanitization, deduplication and cross-tab revocation.')
} finally {
  await browser?.close()
  server.kill()
}
