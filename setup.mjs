// Explicit, local setup only. Nothing here is imported by the HTTP server.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { link, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { audioHelper, audioStatus, projectRoot, resolveTools, toolsHome } from './platform.mjs';

const flags = new Set(process.argv.slice(2));
const codex = flags.has('--codex');
const app = flags.has('--app-audio');
const voice = flags.has('--voice') || app;
const install = flags.has('--install');
const windows = process.platform === 'win32';
const usage = 'node setup.mjs [--install] [--codex] [--voice | --app-audio]';
try {
  process.loadEnvFile(join(projectRoot, '.env'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

function run(cmd, ...args) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', cwd: projectRoot });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(cmd + ' failed (' + result.status + ')');
}

function report() {
  const tools = resolveTools();
  console.log('Node', process.versions.node, process.platform, process.arch);
  console.log('Text + OpenRouter: no external tools needed.');
  for (const [name, path] of Object.entries(tools)) console.log(name, path || 'not found');
  const audio = audioStatus();
  console.log('Application audio:', audio.reason || 'ready');
  return (!codex || tools.codex) && (!voice || (tools.ffmpeg && tools.whisper && tools.model)) && (!app || audio.ready);
}

async function download(url, destination, expected) {
  console.log('Downloading', url);
  const response = await fetch(url, { signal: AbortSignal.timeout(3600000) });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const hash = createHash('sha256');
  await pipeline(response.body, async function* (chunks) {
    for await (const chunk of chunks) {
      hash.update(chunk);
      yield chunk;
    }
  }, createWriteStream(destination, { flags: 'wx' }));
  if (hash.digest('hex') !== expected) throw new Error('SHA-256 mismatch: ' + url);
}

async function installLocal({ whisper, model }) {
  await mkdir(toolsHome, { recursive: true });
  const dir = await mkdtemp(join(toolsHome, 'download-'));
  try {
    if (whisper) {
      const url = 'https://api.github.com/repos/ggml-org/whisper.cpp/releases/latest';
      const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw new Error('GitHub API: ' + response.status);
      const asset = (await response.json()).assets.find(item => item.name === 'whisper-bin-x64.zip');
      if (!asset?.browser_download_url.startsWith('https://github.com/ggml-org/whisper.cpp/releases/download/') ||
          !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw new Error('No verified Windows x64 Whisper release.');
      const zip = join(dir, 'whisper.zip');
      await download(asset.browser_download_url, zip, asset.digest.slice(7));
      const unpacked = join(dir, 'bin');
      await mkdir(unpacked);
      run('tar.exe', '-xf', zip, '-C', unpacked);
      const files = await readdir(unpacked, { recursive: true });
      const exe = files.find(file => /(^|[\\/])whisper-cli\.exe$/i.test(file));
      if (!exe) throw new Error('whisper-cli.exe missing from archive.');
      const target = join(toolsHome, 'whisper');
      if (existsSync(target)) throw new Error('Already exists: ' + target);
      await rename(dirname(join(unpacked, exe)), target);
    }
    if (model) {
      const name = 'ggml-large-v3.bin';
      const path = join(dir, name);
      await download('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/' + name,
        path, '64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2');
      await link(path, join(toolsHome, name));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function setup() {
  if ([...flags].some(flag => !['--install', '--codex', '--voice', '--app-audio'].includes(flag)) ||
      (install && !voice && !codex)) throw new Error(usage);
  if (!install) {
    if (!report()) process.exitCode = 1;
    return;
  }
  if (!windows && process.platform !== 'darwin') throw new Error('Automatic setup requires macOS or Windows.');
  if (app && !audioStatus().supported) throw new Error('Application audio requires macOS 26 or Windows build 20348+.');
  const tools = resolveTools();
  const packages = [];
  for (const [key, requested, variable, name] of [
    ['codex', codex, 'CODEX_BIN', windows ? 'OpenAI.Codex' : 'codex'],
    ['ffmpeg', voice, 'FFMPEG_BIN', windows ? 'Gyan.FFmpeg' : 'ffmpeg'],
    ['whisper', voice, 'WHISPER_BIN', windows ? null : 'whisper.cpp'],
    ['model', voice, 'WHISPER_MODEL', null],
  ]) {
    if (!requested || tools[key]) continue;
    if (process.env[variable]) throw new Error('Check the configured path: ' + variable);
    if (name) packages.push(name);
  }
  const whisper = windows && voice && !tools.whisper;
  const model = voice && !tools.model;
  if (whisper && process.arch !== 'x64') throw new Error('Set WHISPER_BIN manually on Windows ARM.');
  if (whisper && existsSync(join(toolsHome, 'whisper'))) throw new Error('Check ~/.prompt-party/whisper.');
  if (model && existsSync(join(toolsHome, 'ggml-large-v3.bin'))) throw new Error('Check ~/.prompt-party/ggml-large-v3.bin.');
  for (const name of packages) {
    if (windows) run('winget.exe', 'install', '--id', name, '--exact', '--source', 'winget', '--no-upgrade');
    else run('brew', 'install', ...(name === 'codex' ? ['--cask'] : []), name);
  }
  if (whisper || model) await installLocal({ whisper, model });
  if (app && !audioStatus().ready) {
    if (existsSync(audioHelper())) throw new Error('Check the existing audio helper.');
    if (windows) run('cmd.exe', '/d', '/c', 'native\\windows\\build.cmd');
    else run('sh', 'native/build.sh');
  }
  if (codex) console.log('ChatGPT: run codex login in your terminal.');
  if (!report()) throw new Error('Reopen your terminal and check PATH, then run ' + usage);
}

setup().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
