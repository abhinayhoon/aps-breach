// Generate the OG preview image (1200×630) from the live BREACH application
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const port = 5299
const service = spawn(process.execPath, ['server/index.mjs', '--production', '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
let browser
try {
  await Promise.race([once(service.stdout, 'data'), once(service, 'exit').then(() => { throw Error('Server exited') })])
  browser = await chromium.launch(process.platform === 'darwin' ? { channel: 'chrome' } : {})
  const context = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 2, reducedMotion: 'reduce' })
  const page = await context.newPage()
  await page.goto(`http://localhost:${port}`)
  await page.waitForFunction(() => document.getElementById('workspace').dataset.renderer === 'webgl')
  await page.evaluate(() => document.fonts.ready)
  // Let the sculpture render a few frames
  await delay(1200)
  await page.screenshot({ path: 'public/breach-preview.jpg', type: 'jpeg', quality: 92 })
  console.log('OG preview image generated: public/breach-preview.jpg')
} finally {
  await browser?.close()
  service.kill('SIGTERM')
}
