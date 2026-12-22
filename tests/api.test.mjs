import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { game, image, jpeg, key, root } from './http-fixture.mjs';

const pair = { target: image, generated: image };
const router = { provider: 'openrouter', prepareProvider: 'openrouter', judgeProvider: 'openrouter', apiKey: key };
const model = 'openai/gpt-image-2.6-flare';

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

test('English cards accept irregular and alternative plurals only when quoted', async t => {
  const { api, mock } = await game(t);
  await api('image-generator', router);
  const words = ['fisherman', 'tomato', 'shelf', 'scarf', 'octopus', 'cactus', 'life'];
  for (const forms of [
    ['fishermen', 'tomatoes', 'shelves', 'scarves', 'octopi', 'cacti', 'lives'],
    ['fishermen', 'tomatoes', 'shelves', 'scarfs', 'octopuses', 'cactuses', 'lives'],
  ]) {
    mock.prepare.violations = forms.map((heard, i) => ({ word: words[i], heard }));
    const prepare = transcript => api('prepare', { language: 'en', words, transcript });
    assert.deepEqual((await prepare(forms.join(', '))).violations, words);
    assert.deepEqual((await prepare('A snowy landscape')).violations, []);
  }
});

test('Flare is recommended by default but a saved FLUX choice wins', async t => {
  const { api, mock } = await game(t);
  const initial = await api('status');
  assert.equal(initial.imageGenerator.provider, 'codex');
  assert.equal(initial.imageGenerator.openRouterModel, model);
  assert.equal(initial.openRouterModels[0].id, model);
  assert.deepEqual(initial.openRouterModels.filter(m => m.recommended).map(m => m.id), [model]);
  await api('image-generator', router);
  await api('generate', { prompt: 'cat' });
  assert.equal(mock.calls[0].model, model);
  assert.equal(mock.calls[0].quality, 'medium');
  const flux = 'black-forest-labs/flux-3-1-image';
  await api('image-generator', { model: flux });
  await api('image-generator', { provider: 'codex' });
  assert.equal((await api('image-generator', { provider: 'openrouter' })).imageGenerator.model, flux);
  await api('generate', { prompt: 'cat' });
  assert.equal(mock.calls[1].model, flux);
  assert.equal(mock.calls[1].quality, 'low');
});

test('connection check is explicit, free of credentials and independent of generation', async t => {
  const { api, mock } = await game(t);
  await api('image-generator', router);
  await api('status');
  assert.equal(mock.checks, undefined);
  assert.deepEqual(await api('check-openrouter', {}), { reachable: true });
  assert.equal(mock.checks, 1);
  assert.equal(mock.checkAuth, undefined);
  mock.error = 503;
  await api('check-openrouter', {}, 502);
  assert.equal(mock.calls.length, 0);
});
