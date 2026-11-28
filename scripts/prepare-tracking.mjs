import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const output = fileURLToPath(new URL('../public/tracking/', import.meta.url));
const library = dirname(fileURLToPath(import.meta.resolve('@mediapipe/tasks-vision')));
const model = join(output, 'hand_landmarker.task');
const digest = 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1';
const source = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const verified = (buffer) => createHash('sha256').update(buffer).digest('hex') === digest;

await mkdir(join(output, 'wasm'), { recursive: true });
const runtimeFiles = (await readdir(join(library, 'wasm'))).filter(file => /\.(js|wasm)$/.test(file));
for (const file of await readdir(join(output, 'wasm'))) {
  if (!runtimeFiles.includes(file)) await rm(join(output, 'wasm', file));
}
await Promise.all(runtimeFiles.map(file =>
  copyFile(join(library, 'wasm', file), join(output, 'wasm', file))
));
await copyFile(join(library, 'vision_bundle.mjs'), join(output, 'vision.mjs'));
await copyFile(new URL('hand-worker.js', import.meta.url), join(output, 'hand-worker.js'));
if (!await readFile(model).then(verified, () => false)) {
  const response = await fetch(source, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error('Hand tracking model download failed (' + response.status + ')');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!verified(bytes)) throw new Error('Hand tracking model integrity check failed.');
  const temporary = model + '.' + process.pid;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, model);
  } finally {
    await rm(temporary, { force: true });
  }
}
