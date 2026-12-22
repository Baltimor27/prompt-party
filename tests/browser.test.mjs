import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = new URL('../', import.meta.url);
const origin = 'http://localhost:4173';
const model = 'openai/gpt-image-2.6-flare';
let browser, generated;

before(async () => {
  generated = 'data:image/jpeg;base64,' + (await readFile(new URL('assets/demo.jpg', root))).toString('base64');
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'],
  });
});
after(async () => browser?.close());

// No game server. Every request is fulfilled from this checkout or a test double.
async function game(t, options = {}) {
  const context = await browser.newContext({
    serviceWorkers: 'block', locale: 'ru-RU', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 },
  });
  context.setDefaultTimeout(5000);
  const errors = [];
  context.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  const calls = [];
  const settings = { provider: 'codex', prepareProvider: 'codex', judgeProvider: 'auto', hasKey: false };
  function status() {
    return {
      codex: options.codex !== false, speech: !options.noSpeech, model: options.noSpeech ? null : 'Large v3',
      ffmpegReady: !options.noSpeech, whisperReady: !options.noSpeech, modelReady: !options.noSpeech,
      applicationAudio: options.audio || { supported: true, ready: true, platform: 'darwin' },
      openRouterModels: [{ id: model, label: 'Flare' }],
      imageGenerator: { provider: settings.provider, openRouterModel: model, hasKey: settings.hasKey, label: 'Image' },
      preparation: { provider: settings.prepareProvider, label: 'Preparation', shortLabel: 'Prep' },
      judge: { provider: settings.judgeProvider, label: 'Terra', shortLabel: 'Terra' },
    };
  }
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin === origin) {
      if (path === '/' || /^\/(?:[\w.-]+\.(?:js|mjs|css)|assets\/(?:library\/)?[\w-]+\.jpg)$/.test(path)) {
        return route.fulfill({ path: fileURLToPath(new URL(path === '/' ? 'index.html' : path.slice(1), root)) });
      }
      if (!path.startsWith('/api/')) {
        errors.push('Unexpected path: ' + path);
        return route.abort();
      }
      const api = path.slice('/api/'.length);
      const reply = (json, status = 200) => route.fulfill({ json, status });
      const body = req.headers()['content-type']?.startsWith('application/json') ? req.postDataJSON() : undefined;
      calls.push({ api, body, size: req.postDataBuffer()?.length, language: req.headers()['x-game-language'] });
      switch (api) {
        case 'status': return reply(status());
        case 'check-openrouter': return reply({ reachable: true });
        case 'application-audio/apps': return reply({ applications: [{ id: 'test.app', name: 'Толк' }] });
        case 'application-audio/start': return reply({ id: 'recording' });
        case 'application-audio/finish': return reply({ transcript: 'The ice is melting' });
        case 'image-generator':
          Object.assign(settings, body, { hasKey: Boolean(body.apiKey) });
          return reply(status());
        case 'transcribe': return reply({ transcript: 'Голосовой ответ' });
        case 'prepare': return reply({
          prompt: body.transcript, violations: options.violations?.(body) || [], wordModel: 'test-prep',
        });
        case 'generate':
          if (options.generate) return options.generate(route, body);
          return reply({ image: generated, provider: settings.provider, model: 'test-image' });
        case 'generate/cancel': return reply({ cancelled: true });
        case 'judge':
          if (options.judge) return options.judge(route);
          if (options.failJudge) {
            options.failJudge = false;
            return reply({ error: 'Test failure' }, 502);
          }
          return reply({ score: 90, scene: 90, layout: 90, appearance: 90, verdict: 'OK', model: 'test-judge' });
        case 'history-images': return reply({ original: '/assets/original.jpg', generated: '/assets/demo.jpg' });
      }
    }
    errors.push('Unexpected request: ' + path);
    await route.abort();
  });
  const page = await context.newPage();
  await page.goto(origin);
  await page.waitForSelector('#game');
  return { page, calls: api => calls.filter(c => c.api === api) };
}

test('fresh game starts at 35 seconds and retains a host-selected timer on reload', async t => {
  const { page: p } = await game(t);
  assert.equal(await p.textContent('#seconds'), '35');
  assert.match(await p.textContent('#edit-duration'), /35/);
  await p.click('#settings');
  assert.equal(await p.inputValue('#duration'), '35');
  await p.fill('#duration', '20');
  await saveSettings(p);
  await p.reload();
  await p.waitForSelector('#game');
  assert.equal(await p.textContent('#seconds'), '20');
  await p.click('#settings');
  assert.equal(await p.inputValue('#duration'), '20');
});

async function setup(p, players = 'Лена', rounds = '1') {
  await p.click('#settings');
  await p.fill('#names', players);
  await p.selectOption('#round-limit', rounds);
  await p.selectOption('#deal-order', 'library');
  await saveSettings(p);
}

async function saveSettings(p) {
  await p.click('#settings-form button[type=submit]');
  await p.waitForSelector('#settings-dialog', { state: 'hidden' });
}

async function submit(p, text = 'Описание') {
  await p.click('#manual');
  await p.fill('#timed-description', text);
  await p.click('#start');
}

async function result(p, points) {
  await p.waitForSelector('#reveal-dialog');
  assert.equal(await p.textContent('#reveal-total strong'), String(points));
  await p.click('#close-reveal');
}

async function download(p, selector) {
  const event = p.waitForEvent('download');
  await p.click(selector);
  return readFile(await (await event).path());
}

async function backup(p) {
  await p.click('#settings');
  const data = await download(p, '#save-backup');
  await p.click('#close-settings');
  return JSON.parse(data);
}

async function restore(p, data) {
  await p.click('#settings');
  await p.setInputFiles('#backup-file', {
    name: 'test.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  });
}

test('demo without login shows two images and leaves no result', async t => {
  const { page: p, calls } = await game(t, { codex: false });
  await p.click('#demo');
  for (const id of ['#reveal-target', '#reveal-generated']) await p.locator(id).evaluate(img => img.decode());
  await result(p, 91);
  await p.click('#demo');
  assert.equal(calls('generate').length, 0);
  assert.equal((await backup(p)).state.attempts.length, 0);
});

test('edit library, navigate, reorder, disable, upload, delete and deal first active card', async t => {
  const { page: p } = await game(t);
  await setup(p);
  await p.click('#library');
  const previews = p.locator('.library-card-preview');
  assert.equal(await previews.count(), 125);
  await previews.first().click();
  await p.click('#card-viewer-next');
  await p.click('#card-viewer-edit');
  await p.fill('#card-name', 'Test card');
  await p.fill('#card-words', 'Слово, слово, тест');
  await p.click('#save-card');
  await p.click('[data-card=penguin][data-move=up]');
  await previews.first().click();
  assert.equal(await p.textContent('#card-viewer-title'), 'Test card');
  assert.equal(await p.locator('#card-viewer-words li').count(), 2);
  await p.click('#card-viewer-close');
  await p.locator('#library-cards input[type=checkbox]').nth(1).uncheck();
  await p.click('#add-card');
  await p.setInputFiles('#card-image', { name: 'Extra.jpg', mimeType: 'image/jpeg', buffer: await readFile(new URL('assets/demo.jpg', root)) });
  await p.waitForSelector('#card-preview');
  await p.click('#save-card');
  assert.equal(await previews.count(), 126);
  await previews.last().click();
  await p.click('#card-viewer-edit');
  p.once('dialog', d => d.accept());
  await p.click('#delete-card');
  assert.equal(await previews.count(), 125);
  await p.click('#close-library');
  const { state } = await backup(p);
  assert.equal(state.cards[1].active, false);
  assert.equal(state.cards.some(card => card.name === 'Extra'), false);
  await p.reload();
  await p.click('#manual');
  await p.waitForSelector('#timed-description');
  assert.equal(await p.getAttribute('#target', 'src'), '/assets/penguin.jpg');
  assert.match(await p.textContent('#taboo-words'), /слово/i);
});

test('retry judgement only, persist results, correct transcript, count all taboo words, finish and export', async t => {
  const { page: p, calls } = await game(t, {
    failJudge: true,
    violations: ({ transcript, words }) => transcript === 'Все' ? words : [words[0], words[0]],
  });
  await setup(p, 'Лена\nИван');
  await submit(p);
  await p.waitForSelector('#round-error');
  assert.equal(await p.textContent('#round-error'), 'Test failure');
  await p.click('#start');
  await result(p, 75);
  assert.deepEqual(['prepare', 'generate', 'judge'].map(k => calls(k).length), [1, 1, 2]);
  await p.reload();
  await p.waitForSelector('#score');
  assert.equal(await p.isVisible('#reveal-dialog'), false);
  await p.click('#edit-transcript');
  await p.fill('#description', 'Все');
  await p.click('#text-form button[type=submit]');
  await result(p, 0);
  assert.equal(calls('history-images')[0].body.roundId, calls('history-images')[1].body.roundId);
  await p.click('#start');
  await p.waitForSelector('#manual');
  assert.equal(await p.inputValue('#player'), 'иван');
  await submit(p);
  await result(p, 75);
  await p.click('#open-history');
  assert.equal(await p.locator('.history-item').count(), 2);
  assert.equal(await p.locator('.history-pictures img').count(), 4);
  await p.click('#close-history');
  await p.click('#open-scoreboard');
  assert.equal(await p.locator('#scoreboard-table .current-tag').count(), 0);
  const csv = await download(p, '#scoreboard-dialog [data-export=csv]');
  assert.match(csv.toString(), /1;Иван;75;90;1;75/);
  const png = await download(p, '#scoreboard-dialog [data-export=png]');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  await p.click('#close-scoreboard');
  await p.click('#start');
  await p.waitForSelector('#finale-dialog');
  assert.match(await p.textContent('#podium'), /Иван/);
  await p.click('#close-finale');
  const data = await backup(p);
  assert.deepEqual(data.state.attempts.map(a => a.points), [0, 75]);
  await p.click('#settings');
  p.once('dialog', d => d.accept());
  await p.click('#reset-score');
  await p.waitForSelector('#manual');
  assert.equal(await p.isVisible('#open-history'), false);
  p.once('dialog', d => d.accept());
  await restore(p, data);
  await p.waitForSelector('#open-history');
  await p.reload();
  await p.waitForSelector('#open-history');
  assert.deepEqual((await backup(p)).state.attempts, data.state.attempts);
});


test('cancel generation by ID and retry without preparing the prompt twice', async t => {
  let pending;
  const options = { generate(route, body) { pending = { route, body }; } };
  const { page: p, calls } = await game(t, options);
  await setup(p);
  const started = p.waitForRequest(origin + '/api/generate');
  await submit(p);
  await started;
  await p.waitForSelector('#stop-generation');
  assert.equal(await p.textContent('#processing-percent'), '50%');
  await p.click('#stop-generation');
  await p.waitForSelector('#round-error');
  assert.equal(calls('generate/cancel')[0].body.id, pending.body.id);
  await pending.route.abort();
  delete options.generate;
  await p.click('#start');
  await result(p, 90);
  assert.equal(calls('prepare').length, 1);
  assert.equal(calls('generate').length, 2);
});

test('record fake microphone and submit audio bytes to local transcription', async t => {
  const { page: p, calls } = await game(t);
  await setup(p);
  await p.click('#start');
  await p.waitForSelector('#target');
  await p.waitForFunction(() => Number(document.querySelector('#seconds').textContent) < 35);
  await p.click('#start');
  await result(p, 90);
  assert.ok(calls('transcribe')[0].size > 0);
  assert.equal(calls('transcribe')[0].language, 'ru');
  assert.equal(calls('prepare')[0].body.transcript, 'Голосовой ответ');
});

test('reject a corrupt backup before confirmation and preserve the original game', async t => {
  const { page: p } = await game(t);
  await setup(p);
  const data = await backup(p);
  data.state.round = { id: 'bad', playerId: 'лена', target: '/assets/original.jpg', words: 'broken' };
  let confirmed = false;
  p.once('dialog', d => { confirmed = true; return d.dismiss(); });
  await restore(p, data);
  await p.waitForSelector('#settings-message');
  assert.equal(confirmed, false);
  await p.reload();
  assert.equal((await backup(p)).state.round, null);
  assert.equal(await p.inputValue('#player'), 'лена');
});

test('second tab cannot overwrite the first and resumes once the lock is released', async t => {
  const { page: first } = await game(t);
  const second = await first.context().newPage();
  await second.goto(origin);
  await second.waitForSelector('#session-conflict');
  assert.equal(await second.isVisible('#settings'), false);
  await setup(first);
  await first.close();
  await second.reload();
  await second.waitForSelector('#game');
  assert.equal(await second.inputValue('#player'), 'лена');
});

for (const judge of ['auto', 'openrouter']) {
  test('OpenRouter with ' + judge + ' judge can play without a Codex login', async t => {
    const { page: p, calls } = await game(t, { codex: false, noSpeech: true });
    await p.click('#settings');
    await p.fill('#names', 'Иван');
    await p.selectOption('#image-provider', 'openrouter');
    await p.selectOption('#prepare-provider', 'openrouter');
    await p.selectOption('#judge-provider', judge);
    await p.click('#settings-form button[type=submit]');
    await p.waitForSelector('#settings-message');
    assert.equal(calls('image-generator').length, 0);
    const fakeKey = 'test-key-not-a-real-credential';
    await p.fill('#openrouter-key', fakeKey);
    await saveSettings(p);
    assert.equal(calls('image-generator')[0].body.apiKey, fakeKey);
    await submit(p);
    await result(p, 90);
    const saved = await backup(p);
    assert.equal(saved.state.attempts[0].imageProvider, 'openrouter');
    assert.ok(!JSON.stringify(saved).includes(fakeKey));
  });
}


test('use the selected application and choose speech language independently', async t => {
  const { page: p, calls } = await game(t);
  await p.click('#settings');
  await p.fill('#names', 'Иван');
  await p.selectOption('#audio-source', 'test.app');
  await p.selectOption('#speech-language', 'en');
  await saveSettings(p);
  await p.reload();
  await p.waitForSelector('#game');
  assert.match(await p.textContent('#round-audio-source'), /Толк/);
  await p.click('#start');
  await p.waitForSelector('#target');
  await p.click('#start');
  await result(p, 90);
  assert.equal(calls('application-audio/start')[0].body.appID, 'test.app');
  assert.equal(calls('application-audio/finish')[0].body.id, 'recording');
  assert.equal(calls('application-audio/finish')[0].body.language, 'en');
  assert.equal(calls('transcribe').length, 0);
});

test('English UI and model requests survive reload and changing back keeps the score', async t => {
  const { page: p, calls } = await game(t);
  await setup(p, 'Alice');
  await p.selectOption('#language', 'en');
  await p.waitForSelector('html[lang=en] #game');
  await p.reload();
  await p.waitForSelector('html[lang=en] #game');
  assert.match(await p.textContent('#settings'), /Settings/i);
  await p.click('#manual');
  await p.fill('#timed-description', 'A furry friend');
  assert.equal(await p.isDisabled('#language'), true);
  assert.doesNotMatch(await p.textContent('#taboo-words'), /[а-яё]/i);
  await p.click('#start');
  await result(p, 90);
  for (const api of ['prepare', 'generate', 'judge']) assert.equal(calls(api)[0].body.language, 'en');
  await p.selectOption('#language', 'ru');
  await p.waitForSelector('html[lang=ru] #game');
  assert.match(await p.textContent('#settings'), /Настройки/);
  assert.equal((await backup(p)).state.attempts[0].points, 90);
});


test('normalize a PNG result to JPEG before judging and archiving a text turn without FFmpeg', async t => {
  const options = { noSpeech: true };
  const { page: p, calls } = await game(t, options);
  const image = await p.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1800;
    canvas.height = 1200;
    return canvas.toDataURL('image/png');
  });
  options.generate = route => route.fulfill({ json: { image, provider: 'codex', model: 'mock' } });
  await setup(p);
  await submit(p);
  await result(p, 90);
  const jpeg = calls('judge')[0].body.generated;
  assert.ok(jpeg.startsWith('data:image/jpeg;base64,/9j/'));
  assert.ok(calls('history-images')[0].body.generated === jpeg);
  await p.locator('#generated').evaluate(img => img.decode());
  assert.deepEqual(await p.locator('#generated').evaluate(img => [img.naturalWidth, img.naturalHeight]), [1536, 1024]);
});

test('manual image can rescue a failed generation without repeating any paid steps', async t => {
  const { page: p, calls } = await game(t, {
    generate: route => route.fulfill({ status: 502, json: { error: 'Test failure' } }),
  });
  await setup(p);
  await submit(p);
  await p.waitForSelector('#fallback-image');
  await p.setInputFiles('#result-file', fileURLToPath(new URL('assets/demo.jpg', root)));
  await result(p, 90);
  assert.deepEqual(['prepare', 'generate', 'judge'].map(k => calls(k).length), [1, 1, 1]);
  assert.equal((await backup(p)).state.attempts[0].imageProvider, 'file');
});


test('storage failure keeps the tournament in memory and rejects a destructive restore', async t => {
  const { page: p } = await game(t);
  await setup(p);
  const old = await backup(p);
  await p.evaluate(() => {
    IDBObjectStore.prototype.put = function () {
      throw new DOMException('Storage full', 'QuotaExceededError');
    };
  });
  await submit(p);
  await result(p, 90);
  assert.match(await p.textContent('#round-error'), /Не удалось сохранить/);
  p.once('dialog', d => d.accept());
  await restore(p, old);
  await p.waitForSelector('#settings-message');
  assert.match(await p.textContent('#settings-message'), /не изменён/);
  await p.click('#close-settings');
  await p.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  assert.match(await p.textContent('#round-error'), /Сохраните резервную копию/);
  assert.equal((await backup(p)).state.attempts[0].points, 90);
});


test('ignore a stale judge response after editing an active turn', async t => {
  let pending;
  const options = { judge(route) { pending = route; } };
  const { page: p, calls } = await game(t, options);
  await setup(p);
  const started = p.waitForRequest(origin + '/api/judge');
  await submit(p, 'Старый ответ');
  await started;
  await p.click('#edit-transcript');
  await p.fill('#description', 'Новый ответ');
  await p.click('#text-form button[type=submit]');
  delete options.judge;
  await pending.fulfill({ json: { score: 10, scene: 10, layout: 10, appearance: 10, verdict: 'Stale' } });
  await result(p, 90);
  assert.equal(calls('judge').length, 2);
  assert.equal(calls('generate')[1].body.prompt, 'Новый ответ');
  assert.equal(calls('history-images').length, 1);
  assert.equal((await backup(p)).state.attempts.length, 1);
});

test('unsupported application capture does not block text turns', async t => {
  const { page: p, calls } = await game(t, {
    audio: { platform: 'linux', supported: false, ready: false }, noSpeech: true,
  });
  await p.click('#settings');
  assert.ok(await p.isHidden('#refresh-audio-apps'));
  assert.equal(calls('application-audio/apps').length, 0);
  await p.fill('#names', 'Иван');
  await saveSettings(p);
  await submit(p);
  await result(p, 90);
});

test('real HTTP roundtrip from Chrome through the game server, without Codex or FFmpeg', async t => {
  const { game: startGame, key } = await import('./http-fixture.mjs');
  const { url, mock } = await startGame(t, { withUI: true });
  const p = await browser.newPage({ reducedMotion: 'reduce' });
  t.after(() => p.close());
  p.setDefaultTimeout(7000);
  await p.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
  await p.goto(url);
  await p.click('#settings');
  await p.fill('#names', 'Ada');
  await p.selectOption('#deal-order', 'library');
  for (const id of ['prepare', 'image', 'judge']) await p.selectOption('#' + id + '-provider', 'openrouter');
  assert.equal(await p.inputValue('#openrouter-model'), model);
  assert.match(await p.textContent('#openrouter-model option:checked'), /★ GPT Image 2.6 Flare · оптимально для турнира/);
  await p.fill('#openrouter-key', key);
  await saveSettings(p);
  await submit(p, 'Кот сидит у ёлочки.');
  await result(p, 45);
  assert.equal(mock.calls.length, 3);
  assert.equal(mock.calls[1].model, model);
  assert.equal(mock.calls[2].messages[0].content.length, 3);
  await p.reload();
  await p.waitForSelector('#game');
  const saved = await backup(p);
  assert.equal(saved.state.attempts.length, 1);
  const [attempt] = saved.state.attempts;
  assert.equal(attempt.points, 45);
  assert.deepEqual(attempt.violations, ['кот', 'ёлка']);
  assert.ok(!JSON.stringify(saved).includes(key));
  for (const path of Object.values(attempt.pictures)) {
    assert.match(path, /^\/history\//);
    const response = await p.request.get(url + path);
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['content-type'], 'image/jpeg');
  }
});

test('diagnostics follow unsaved settings and never post the key or activate a model', async t => {
  const { page: p, calls } = await game(t);
  await p.click('#settings');
  await p.click('#check-local');
  await p.waitForSelector('#engine-status:has-text("ChatGPT")');
  assert.equal(calls('check-openrouter').length, 0);
  for (const id of ['prepare', 'image', 'judge']) await p.selectOption('#' + id + '-provider', 'openrouter');
  assert.doesNotMatch(await p.textContent('#engine-status'), /ChatGPT/);
  const draft = 'synthetic-unsaved-key';
  await p.fill('#openrouter-key', draft);
  await p.click('#check-local');
  await p.waitForSelector('#engine-status:has-text("Соединение с OpenRouter установлено")');
  assert.match(await p.textContent('#engine-status'), /не сохранён/);
  assert.equal(await p.inputValue('#openrouter-key'), draft);
  assert.deepEqual(calls('check-openrouter')[0].body, {});
  assert.equal(calls('image-generator').length, 0);
  assert.equal(calls('generate').length, 0);
  await saveSettings(p);
  await p.click('#settings');
  assert.match(await p.textContent('#engine-status'), /токен найден/);
  assert.doesNotMatch(await p.textContent('#engine-status'), /ChatGPT|не сохранён/);
});
