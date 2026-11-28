import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { transformWithOxc } from 'vite'

const source = await readFile(new URL('../src/transfer.ts', import.meta.url), 'utf8')
const { code } = await transformWithOxc(source, 'transfer.ts')
const transfer = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))

test('streaming SHA-256 matches the platform implementation without a monolithic blob read', async () => {
  const bytes = Buffer.alloc(1024 * 1024 + 37)
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 29 + 17) % 251
  const blob = new Blob([bytes])
  const progress = []
  const digest = await transfer.sha256(blob, value => progress.push(value))
  assert.equal(digest, createHash('sha256').update(bytes).digest('hex'))
  assert.equal(progress.at(-1), 1)
  assert.equal(await transfer.sha256(new Blob([])), createHash('sha256').update(Buffer.alloc(0)).digest('hex'))
})

test('binary frames retain ordered payload bytes and reject malformed headers', () => {
  const payload = new Uint8Array([8, 6, 7, 5, 3, 0, 9]).buffer
  const frame = transfer.encodeChunk(41, payload)
  const decoded = transfer.decodeChunk(frame)
  assert.equal(decoded.sequence, 41)
  assert.deepEqual([...new Uint8Array(decoded.payload)], [8, 6, 7, 5, 3, 0, 9])
  assert.equal(transfer.decodeChunk(new ArrayBuffer(5)), null)
})

test('previews are limited to matching non-active raster image types', () => {
  for (const [type, name] of [
    ['image/jpeg', 'photo.jpg'],
    ['image/png', 'photo.PNG'],
    ['image/gif', 'photo.gif'],
    ['image/webp', 'photo.webp'],
    ['image/avif', 'photo.avif'],
    ['image/bmp', 'photo.bmp'],
  ]) assert.equal(transfer.canPreview(type, name), true)
  for (const [type, name] of [
    ['image/svg+xml', 'image.svg'],
    ['text/html', 'page.html'],
    ['application/xhtml+xml', 'page.xhtml'],
    ['image/png', 'page.html'],
    ['text/html', 'page.png'],
    ['', 'unknown.png'],
  ]) assert.equal(transfer.canPreview(type, name), false)
})
