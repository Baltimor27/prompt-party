import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, copyFile, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

const root = new URL('../', import.meta.url);
const jpeg = (await readFile(new URL('assets/demo.jpg', root))).toString('base64');
const image = 'data:image/jpeg;base64,' + jpeg;
const pair = { target: image, generated: image };
const key = 'synthetic-key-123456';
const router = { provider: 'openrouter', prepareProvider: 'openrouter', judgeProvider: 'openrouter', apiKey: key };
const model = 'openai/gpt-image-2.6-flare';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function game(t) {
  const mock = { calls: [], verdict: { scene: 90, layout: 60, appearance: 40, verdict: 'ok' },
    prepare: { hasDescription: true, prompt: 'picture', violations: [] }, bytes: jpeg };
  const proxy = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const call = JSON.parse(raw);
    mock.calls.push(call);
    res.setHeader('content-type', 'application/json');
    if (mock.wait) return mock.wait();
    if (mock.error) {
      res.writeHead(mock.error);
      return res.end(JSON.stringify({ error: { message: key } }));
    }
    const answer = call.response_format?.json_schema.name === 'prepare' ? mock.prepare : mock.verdict;
    res.end(JSON.stringify(req.url === '/images' ? { data: [{ b64_json: mock.bytes }] }
      : { choices: [{ message: { content: JSON.stringify(answer) } }] }));
  });
  const base = 'http://127.0.0.1:' + await listen(proxy);
  const dir = await mkdtemp(join(tmpdir(), 'party-test-'));
  let child;
  t.after(async () => {
    if (child && child.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    proxy.close();
    proxy.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
  });
  for (const name of await readdir(root)) {
    if (name.endsWith('.mjs')) await copyFile(new URL(name, root), join(dir, name));
  }
  const bin = join(dir, 'mock-cli');
  if (process.platform !== 'win32') {
    await writeFile(bin, `#!/bin/sh
if [ "$1" = login ]; then echo "Logged in using ChatGPT"; exit 0; fi
echo "usage limit. try again at 6:41 PM." >&2
exit 1
`, { mode: 0o700 });
  }
  const reserve = createServer();
  const port = await listen(reserve);
  await new Promise(resolve => reserve.close(resolve));
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: dir, env: { HOME: dir, USERPROFILE: dir, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      PORT: String(port), CODEX_HOME: dir, CODEX_BIN: bin, WHISPER_BIN: join(dir, 'missing'),
      FFMPEG_BIN: join(dir, 'missing'), OPENROUTER_BASE_URL: base },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw Error('server exited'); })]);
  const url = 'http://127.0.0.1:' + port;
  async function api(path, body, status = 200) {
    const res = await fetch(url + '/api/' + path, { signal: AbortSignal.timeout(6000),
      ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
    const data = await res.json();
    assert.equal(res.status, status, path + ' ' + JSON.stringify(data).slice(0, 130));
    assert.ok(!JSON.stringify(data).includes(key));
    return data;
  }
  return { api, mock, url };
}

test('ключ скрыт, не сбрасывается пустым полем и удаляется явно', async t => {
  const { api, mock } = await game(t);
  const status = await api('status');
  assert.equal(status.imageGenerator.hasKey, false);
  assert.equal(status.judge.mode, 'codex');
  assert.equal(status.speech, false);
  await api('image-generator', { ...router, model });
  const saved = await api('image-generator', { apiKey: '' });
  assert.equal(saved.imageGenerator.keyHint, '3456');
  assert.equal(saved.imageGenerator.model, model);
  await api('image-generator', { removeKey: true });
  await api('generate', { prompt: 'cat' }, 503);
  assert.equal(mock.calls.length, 0);
});

test('проверка ввода до обращения к провайдеру', async t => {
  const { api, mock, url } = await game(t);
  await api('image-generator', router);
  for (const body of [{ model: 'unknown' }, { provider: 'invalid' }, { judgeProvider: 'unknown' }, { apiKey: 'short' }])
    await api('image-generator', body, 400);
  await api('prepare', { transcript: ' ', words: [] }, 400);
  await api('prepare', { transcript: 'hello', words: Array(21).fill('a') }, 400);
  await api('generate', { id: 'bad', prompt: 'cat' }, 400);
  await api('generate', { prompt: '...' }, 422);
  await api('judge', { ...pair, target: 'bad' }, 400);
  await api('transcribe', {}, 415);
  await api('history-images', { ...pair, roundId: 'bad' }, 400);
  for (const name of ['.env', '.local-settings.json', 'server.mjs', 'history/'])
    assert.equal((await fetch(url + '/' + name)).status, 404);
  assert.equal((await fetch(url + '/api/prepare', { method: 'POST', headers: { Origin: 'https://example.org' } })).status, 403);
  assert.equal(mock.calls.length, 0);
});

test('семейства слов, регистр, обратная цитата и защита от ложных штрафов', async t => {
  const { api, mock } = await game(t);
  await api('image-generator', router);
  mock.prepare.violations = [{ word: 'пингвина', heard: 'пингвин' }, { word: 'лыжи', heard: 'двух досках' },
    { word: 'кот', heard: 'котик' }, { word: 'Дед Мороз', heard: 'Деда Мороза' }];
  const words = ['ёлка', 'елочка', 'снег', 'пингвин', 'лыжи', 'кот', 'Дед Мороз'];
  const transcript = 'ЕЛОЧКОЙ, на снегу. Снежок. Пингвина и Деда Мороза на двух досках. Котёл.';
  const result = await api('prepare', { transcript, words });
  assert.deepEqual(result.violations, ['ёлка', 'снег', 'пингвин', 'Дед Мороз']);
  assert.equal(result.needsWordReview, false);
  mock.prepare = null;
  const fallback = await api('prepare', { transcript: 'снежная гора', words });
  assert.equal(fallback.prompt, 'снежная гора');
  assert.deepEqual(fallback.violations, []);
  assert.equal(fallback.needsWordReview, true);
  mock.prepare = { hasDescription: false };
  await api('prepare', { transcript, words }, 422);
});

test('судейство: веса, проверка нарушений и отказ при неверной шкале', async t => {
  const { api, mock } = await game(t);
  await api('image-generator', router);
  mock.verdict.violations = [];
  const result = await api('judge', { ...pair, wordReview: { words: ['снег'], transcript: 'снежок' } });
  assert.equal(result.score, 75);
  assert.equal(result.judgeProvider, 'openrouter');
  assert.deepEqual(result.violations, ['снег']);
  assert.equal(mock.calls[0].messages[0].content.length, 3);
  mock.verdict.scene = 101;
  await api('judge', pair, 502);
});

test('при лимите в auto включается резерв, а в режиме codex — нет', { skip: process.platform === 'win32' }, async t => {
  const { api, mock } = await game(t);
  await api('image-generator', { apiKey: key });
  const result = await api('judge', pair);
  assert.equal(result.judgeFallback, true);
  assert.match(result.judgeFallbackReason, /6:41 PM/);
  await api('image-generator', { judgeProvider: 'codex' });
  await api('judge', pair, 429);
  assert.equal(mock.calls.length, 1);
});

test('отмена адресная, конкурирующий запрос и смена провайдера блокируются', { timeout: 10000 }, async t => {
  const { api, mock } = await game(t);
  await api('image-generator', router);
  const id = randomUUID();
  const started = new Promise(resolve => { mock.wait = resolve; });
  const pending = api('generate', { id, prompt: 'cat' }, 409);
  await started;
  await api('generate', { prompt: 'another' }, 409);
  await api('image-generator', { provider: 'codex' }, 409);
  assert.equal((await api('generate/cancel', { id: randomUUID() })).cancelled, false);
  assert.equal((await api('generate/cancel', { id })).cancelled, true);
  await pending;
  await api('image-generator', { provider: 'codex' });
});

test('архив идемпотентен и хранит версии одного хода раздельно', async t => {
  const { api, url } = await game(t);
  const first = { ...pair, roundId: randomUUID() };
  const saved = await api('history-images', first);
  assert.deepEqual(await api('history-images', first), saved);
  const original = 'data:image/jpeg;base64,' + (await readFile(new URL('assets/original.jpg', root))).toString('base64');
  const second = await api('history-images', { ...first, generated: original });
  assert.notEqual(saved.generated, second.generated);
  assert.equal(Buffer.from(await (await fetch(url + saved.generated)).arrayBuffer()).toString('base64'), jpeg);
});

test('English prompt, image, judge and inflections without FFmpeg', async t => {
  const { api, mock } = await game(t);
  await api('image-generator', { ...router, model });
  const words = ['cat', 'mouse', 'Christmas tree', 'pancakes', 'bird', 'bus'];
  const transcript = 'Mice next to Christmas trees, a pancake, buses and a catalogue.';
  mock.prepare.violations = ['catalogue', 'mice', 'Christmas trees', 'pancake', 'birds', 'buses']
    .map((heard, i) => ({ word: words[i], heard }));
  const payload = { language: 'en', words, transcript };
  const expected = ['mouse', 'Christmas tree', 'pancakes', 'bus'];
  assert.deepEqual((await api('prepare', payload)).violations, expected);
  assert.match(mock.calls[0].messages[0].content, /English/);
  const generated = await api('generate', { prompt: 'A cat', language: 'en' });
  assert.equal(generated.image, image);
  assert.equal(generated.model, model);
  assert.match(mock.calls[1].prompt, /English description/);
  assert.equal(mock.calls[1].aspect_ratio, '3:2');
  mock.verdict.violations = mock.prepare.violations;
  const judged = await api('judge', { ...pair, language: 'en', wordReview: payload });
  assert.deepEqual(judged.violations, expected);
  assert.match(mock.calls[2].messages[0].content[0].text, /in English/);
  await api('prepare', { ...payload, language: 'fr' }, 400);
  await api('judge', { ...pair, language: 'invalid' }, 400);
  await api('generate', { prompt: 'cat', language: 'invalid' }, 400);
  assert.equal(mock.calls.length, 3);
});

test('unsupported image and provider errors are reported without exposing secrets', async t => {
  const { api, mock } = await game(t);
  await api('image-generator', router);
  mock.bytes = Buffer.from('not an image').toString('base64');
  await api('generate', { prompt: 'cat' }, 502);
  mock.error = 429;
  await api('generate', { prompt: 'cat' }, 429);
  mock.error = 0;
  mock.bytes = jpeg;
  assert.equal((await api('generate', { prompt: 'cat' })).image, image);
});
