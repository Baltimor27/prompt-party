import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { audioStatus, projectRoot, resolveTools } from '../platform.mjs';

const windows = { platform: 'win32', home: 'C:\\Users\\A' };
const mac = { platform: 'darwin', home: '/Users/A' };
function mock(options, files) {
  return { ...options, check: path => files.includes(path) };
}

test('Windows resolves bare executables and absolute paths with spaces, not cmd wrappers', () => {
  const files = ['C:\\Program Files\\codex.exe', 'C:\\Media\\ffmpeg.exe', 'D:\\Voice\\whisper-cli.exe', 'C:\\Models\\voice.bin'];
  const tools = resolveTools({
    Path: 'C:\\bin;"C:\\Program Files"', FFMPEG_BIN: 'C:\\Media\\ffmpeg.exe',
    WHISPER_BIN: 'D:/Voice/whisper-cli.exe', WHISPER_MODEL: 'C:/Models/voice.bin',
  }, mock(windows, files));
  assert.deepEqual(Object.values(tools), files);
  assert.equal(resolveTools({ CODEX_BIN: 'codex.cmd' }, { ...windows, check: () => true }).codex, null);
});

test('Windows finds user-local Whisper and WinGet links on first run', () => {
  const files = ['C:\\Users\\A\\Local\\Microsoft\\WinGet\\Links\\ffmpeg.exe',
    'C:\\Users\\A\\.prompt-party\\whisper\\whisper-cli.exe', 'C:\\Users\\A\\.prompt-party\\ggml-large-v3.bin'];
  const tools = resolveTools({ LOCALAPPDATA: 'C:\\Users\\A\\Local' }, mock(windows, files));
  assert.deepEqual(Object.values(tools), [null, ...files]);
});

test('Explicit missing paths do not silently select existing tools', () => {
  const settings = { CODEX_BIN: '/missing/codex', WHISPER_BIN: '/missing/whisper-cli',
    FFMPEG_BIN: '/missing/ffmpeg', WHISPER_MODEL: '/missing/model' };
  const existing = { ...mac, check: path => !path.includes('/missing/') };
  assert.deepEqual(resolveTools(settings, existing), { codex: null, ffmpeg: null, whisper: null, model: null });
});

test('Mac keeps the existing Meetily order and honours a model override', () => {
  const prefix = '/Users/A/Library/Application Support/com.meetily.ai/models/';
  const large = prefix + 'ggml-large-v3.bin';
  const medium = prefix + 'ggml-medium-q5_0.bin';
  const options = mock(mac, [large, medium, '/custom.bin']);
  assert.equal(resolveTools({}, options).model, large);
  assert.equal(resolveTools({ WHISPER_MODEL: '/custom.bin' }, options).model, '/custom.bin');
  assert.equal(resolveTools({}, mock(mac, [medium])).model, medium);
});

test('Version gates for process capture avoid starting unsupported helpers', () => {
  for (const [platform, version, reason] of [
    ['win32', '10.0.19045', 'version'], ['win32', '10.0.20348', null],
    ['darwin', '24.6.0', 'version'], ['darwin', '25.0.0', null], ['linux', '6.10.1', 'unsupported'],
  ]) {
    const status = audioStatus(platform, version, () => true);
    assert.equal(status.reason, reason);
    assert.equal(status.ready, !reason);
  }
  assert.equal(audioStatus('win32', '10.0.22631', () => false).reason, 'build');
});

test('Setup defaults to diagnosis and rejects unscoped installation', () => {
  const setup = (...args) => spawnSync(process.execPath, [join(projectRoot, 'setup.mjs'), ...args], { encoding: 'utf8' });
  assert.equal(setup().status, 0);
  for (const args of [['--install'], ['--install', '--all']]) {
    const { status, stderr } = setup(...args);
    assert.equal(status, 1);
    assert.match(stderr, /node setup.mjs/);
  }
});

test('Windows helper lists processes as JSON and rejects a stale target without recording', {
  skip: process.platform !== 'win32' || !audioStatus().ready,
}, async () => {
  const { audioHelper } = await import('../platform.mjs');
  const run = (...args) => spawnSync(audioHelper(), args, { timeout: 5000, encoding: 'utf8' });
  const result = run('list');
  assert.equal(result.status, 0, result.stderr);
  const apps = JSON.parse(result.stdout);
  assert.ok(Array.isArray(apps));
  for (const app of apps) assert.match(app.id, /^win-\d+-\d+-\d+$/);
  const stale = run('record', 'win-0-0-0', 'NUL');
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /Refresh/);
});

test('Explicit install skips preconfigured executables and does not replace missing overrides', {
  skip: !['darwin', 'win32'].includes(process.platform),
}, () => {
  // Resolve only files that already exist. Never run Homebrew, WinGet or a download.
  const setup = (changes = {}) => spawnSync(process.execPath, [join(projectRoot, 'setup.mjs'), '--install', '--voice', '--codex'], {
    env: { ...process.env, CODEX_BIN: process.execPath, FFMPEG_BIN: process.execPath,
      WHISPER_BIN: process.execPath, WHISPER_MODEL: join(projectRoot, 'README.md'), ...changes },
    encoding: 'utf8',
  });
  assert.equal(setup().status, 0);
  const missing = setup({ FFMPEG_BIN: join(projectRoot, 'not-installed') });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /FFMPEG_BIN/);
});
