import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localServices } from '../local-services.mjs';

const shell = { skip: process.platform === 'win32' };
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'party tools '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cli = async (name, body) => {
    const file = join(dir, name);
    await writeFile(file, '#!/bin/sh\nset -eu\n' + body + '\n', { mode: 0o700 });
    return file;
  };
  return { dir, cli };
}

test('Whisper receives explicit en/ru flags with a custom model path', shell, async t => {
  const { dir, cli } = await fixture(t);
  const env = {
    PATH: process.env.PATH, WHISPER_MODEL: join(dir, 'model.bin'), CODEX_BIN: join(dir, 'absent'),
    FFMPEG_BIN: await cli('ffmpeg', 'for last in "$@"; do :; done; touch "$last"'),
    WHISPER_BIN: await cli('whisper', `
[ -r "$2" ] && [ -f "$4" ] && [ "$5" = "-l" ] && [ "$8" = "-of" ] || exit 1
echo "$6" > "$9.txt"`),
  };
  const services = localServices(env);
  assert.equal((await services.status()).speech, false);
  await writeFile(env.WHISPER_MODEL, 'mock');
  assert.equal((await services.status()).speech, true);
  for (const language of [undefined, 'ru', 'en']) {
    assert.equal((await services.transcribe(Buffer.from('mock'), language)).transcript, language || 'ru');
  }
});

test('ImageGen accepts only its own output files, without FFmpeg', shell, async t => {
  const { dir, cli } = await fixture(t);
  const output = join(dir, 'generated_images');
  await mkdir(output);
  await copyFile(new URL('../assets/demo.jpg', import.meta.url), join(output, 'demo.jpg'));
  const env = {
    PATH: process.env.PATH, CODEX_HOME: dir, FFMPEG_BIN: join(dir, 'missing'),
    CODEX_BIN: await cli('cli', `
while [ "$1" != "--output-last-message" ]; do shift; done
cat >/dev/null
printf '{"imagePath":"%s/demo.jpg","error":""}' "$ROOT" > "$2"`),
  };
  const generate = ROOT => localServices({ ...env, ROOT }).generate('a cat', {}, new AbortController().signal);
  assert.match((await generate(output)).image, /^data:image\/jpeg;base64,/);
  await copyFile(join(output, 'demo.jpg'), join(dir, 'demo.jpg'));
  await assert.rejects(generate(dir), { status: 502 });
});

test('TLS trust failure is distinguished from a general connection error', async t => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed', { cause: { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' } });
  });
  const services = localServices({ OPENROUTER_BASE_URL: 'http://127.0.0.1:1' });
  const { signal } = new AbortController();
  await assert.rejects(services.checkOpenRouter(signal), /сертификат OpenRouter/);
  await assert.rejects(services.prepareOpenRouter('test', {}, { apiKey: 'synthetic' }, signal), /сертификат OpenRouter/);
});
