import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium, devices } from 'playwright'

async function unusedPort() {
  const probe = createServer()
  await new Promise((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', resolve)
  })
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((err) => (err ? reject(err) : resolve())))
  return port
}

const port = await unusedPort()
const base = `http://localhost:${port}`
const server = spawn(process.execPath, ['server/index.mjs', '--production', '--port', String(port)], {
  env: { ...process.env, RSTREAM_TURN: '0', LOCAL_TURN: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
})

let browser
try {
  await Promise.race([
    once(server.stdout, 'data'),
    once(server, 'exit').then(() => { throw new Error('Production server exited') }),
  ])
  await mkdir('test-results', { recursive: true })
  const chrome = process.env.PLAYWRIGHT_CHANNEL
  browser = await chromium.launch({
    ...(chrome ? { channel: chrome } : process.platform === 'darwin' ? { channel: 'chrome' } : {}),
  })

  const deskCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
  const mobCtx = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1, reducedMotion: 'reduce' })
  const host = await deskCtx.newPage()
  const guest = await mobCtx.newPage()
  const errors = []
  for (const page of [host, guest]) {
    page.on('pageerror', (e) => errors.push(e.message))
  }

  // 1. Desktop first-contact clarity + non-blocking FIELD MANUAL / 001 walkthrough
  await host.goto(base)
  await host.evaluate(() => document.fonts.ready)
  await host.getByText('Transfer files between devices using nothing but a browser and a hand gesture.').waitFor()
  await host.locator('#connect').filter({ hasText: 'Connect device' }).waitFor()
  await host.locator('#choose-file').filter({ hasText: 'Choose files' }).waitFor()
  await host.locator('#open-manual').filter({ hasText: 'Field manual' }).waitFor()
  await host.locator('#guide-stage').filter({ hasText: 'STEP 01 · PAIR' }).waitFor()
  await host.screenshot({ path: 'test-results/onboarding-desktop.png' })

  // Open Field Manual and verify all 5 stages and all 5 controls (Next, Back, Skip, Replay, Close)
  await host.locator('#open-manual').click()
  await host.locator('#field-manual').waitFor({ state: 'visible' })
  await host.locator('#field-manual').getByText('FIELD MANUAL / 001').waitFor()
  const stageLabels = ['PAIR.', 'LOAD.', 'GRAB.', 'THROW.', 'RECEIVE.']
  for (let i = 0; i < stageLabels.length; i++) {
    await host.locator('.manual-stage-name').filter({ hasText: stageLabels[i] }).waitFor()
    await host.locator('#field-manual svg.manual-svg').waitFor({ state: 'visible' })
    if (i === 0) {
      assert.equal(await host.locator('#manual-back').isDisabled(), true)
      await host.screenshot({ path: 'test-results/manual-desktop.png' })
    }
    if (i === 2) {
      // Test Replay increments animation run counter cleanly
      const beforeRun = await host.locator('.manual-plate').getAttribute('data-run')
      await host.locator('#manual-replay').click()
      const afterRun = await host.locator('.manual-plate').getAttribute('data-run')
      assert.equal(Number(afterRun), Number(beforeRun) + 1)
      await host.screenshot({ path: 'test-results/manual-desktop-grab.png' })
    }
    if (i < stageLabels.length - 1) await host.locator('#manual-next').click()
  }
  assert.equal(await host.locator('#manual-next').isDisabled(), true)
  await host.locator('#manual-back').click()
  await host.locator('.manual-stage-name').filter({ hasText: 'THROW.' }).waitFor()
  await host.locator('#manual-skip').click()
  await host.locator('#field-manual').waitFor({ state: 'hidden' })

  // Also verify access from Experiment notes & Close button
  await host.locator('#notes').click()
  await host.locator('#notes-manual').click()
  await host.locator('#field-manual').waitFor({ state: 'visible' })
  await host.locator('#manual-close').click()
  await host.locator('#field-manual').waitFor({ state: 'hidden' })

  // 2. Context-aware progression: choosing a file moves guidance past LOAD to PAIR
  const chooser = host.waitForEvent('filechooser')
  await host.locator('#choose-file').click()
  await (await chooser).setFiles({ name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.from('hello breach') })
  await host.locator('#guide-stage').filter({ hasText: 'PAIR · NEXT' }).waitFor()
  const nextHint = await host.locator('#guide-text').textContent()
  assert.doesNotMatch(nextHint, /Choose files/i)

  // Connect device -> guidance transitions cleanly to pairing code / verification
  await host.locator('#connect').click()
  await host.locator('#guide-stage').filter({ hasText: 'PAIR · SCAN OR ENTER' }).waitFor()
  const inviteUrl = await host.locator('#pairing-url').inputValue()

  // Mobile joins -> verify mobile clarity, responsiveness, and zero horizontal overflow
  await guest.goto(base)
  await guest.evaluate(() => document.fonts.ready)
  await guest.getByText('Transfer files between devices using nothing but a browser and a hand gesture.').waitFor()
  assert.equal(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  await guest.screenshot({ path: 'test-results/onboarding-mobile.png' })

  // Open Field Manual on iPhone 13 portrait -> verify no horizontal overflow and readable layout
  await guest.locator('#open-manual').click()
  await guest.locator('#field-manual').waitFor({ state: 'visible' })
  assert.equal(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  await guest.screenshot({ path: 'test-results/manual-mobile.png' })
  await guest.locator('#manual-close').click()

  // Complete pairing & verify manual stage completion sync + camera error recovery guidance
  await guest.goto(inviteUrl.replace(/https?:\/\/[^/]+/, base))
  await host.locator('#guide-stage').filter({ hasText: 'PAIR · VERIFY' }).waitFor({ timeout: 15_000 })
  await host.locator('#confirm-peer').click()
  await host.locator('#guide-stage').filter({ hasText: 'THROW · READY' }).waitFor({ timeout: 15_000 })
  await host.keyboard.press('Escape')

  // Verify blocked camera recovery cue on context without camera device permission
  const blockedCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const blockedPage = await blockedCtx.newPage()
  blockedPage.on('pageerror', (e) => errors.push(e.message))
  await blockedPage.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => { throw new DOMException('Denied', 'NotAllowedError') },
    })
  })
  await blockedPage.goto(base)
  await blockedPage.locator('#gestures').click()
  await blockedPage.locator('#activate-input').click()
  await blockedPage.locator('#guide-stage').filter({ hasText: 'RECOVERY · CAMERA' }).waitFor({ timeout: 10_000 })
  await blockedCtx.close()

  assert.deepEqual(errors, [])
  console.log('PASS desktop and mobile first-contact onboarding, FIELD MANUAL / 001 stages & controls, live context cues, and recovery tests.')
} finally {
  await browser?.close()
  server.kill('SIGTERM')
}
