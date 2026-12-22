import { accessSync, constants, statSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = fileURLToPath(new URL('.', import.meta.url));
export const toolsHome = join(homedir(), '.prompt-party');

function available(file, mode) {
  try {
    accessSync(file, mode);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

// Never run a .cmd shim through a shell. Only resolve executables on PATH or explicit paths.
export function resolveTools(env = process.env, {
  platform = process.platform, home = homedir(), check = available,
} = {}) {
  const windows = platform === 'win32';
  const path = windows ? win32 : posix;
  const local = path.join(home, '.prompt-party');
  const dirs = (env.PATH || env.Path || '').split(path.delimiter).map(s => s.replace(/^"|"$/g, '')).filter(Boolean);
  if (windows) {
    dirs.push(path.join(local, 'whisper', 'Release'), path.join(local, 'whisper'));
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
  } else if (platform === 'darwin') {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  }
  function binary(name) {
    if (windows && /\.(bat|cmd|ps1)$/i.test(name)) return null;
    const filename = windows && !/\.exe$/i.test(name) ? name + '.exe' : name;
    const candidates = filename.includes('/') || (windows && filename.includes('\\'))
      ? [path.resolve(filename)]
      : dirs.map(dir => path.resolve(dir, filename));
    return candidates.find(file => check(file, constants.X_OK)) ?? null;
  }
  const meetily = path.join(home, 'Library', 'Application Support', 'com.meetily.ai', 'models');
  const models = env.WHISPER_MODEL ? [path.resolve(env.WHISPER_MODEL)] : [
    ...(platform === 'darwin' ? [path.join(meetily, 'ggml-large-v3.bin'), path.join(meetily, 'ggml-medium-q5_0.bin')] : []),
    path.join(local, 'ggml-large-v3.bin'),
  ];
  return {
    codex: binary(env.CODEX_BIN || 'codex'),
    ffmpeg: binary(env.FFMPEG_BIN || 'ffmpeg'),
    whisper: binary(env.WHISPER_BIN || 'whisper-cli'),
    model: models.find(file => check(file, constants.R_OK)) ?? null,
  };
}

export function audioHelper(platform = process.platform) {
  return join(projectRoot, '.audio-helper', platform === 'win32' ? 'PromptPartyAudio.exe' : 'NGGameAudio.app/Contents/MacOS/NGGameAudio');
}

export function audioStatus(platform = process.platform, version = release(), check = available) {
  const [major, , build] = version.split('.').map(Number);
  const known = platform === 'darwin' || platform === 'win32';
  const supported = platform === 'darwin' ? major >= 25 : platform === 'win32' && (major > 10 || (major === 10 && build >= 20348));
  const ready = supported && check(audioHelper(platform), constants.X_OK);
  const reason = !known ? 'unsupported' : !supported ? 'version' : ready ? null : 'build';
  return { platform, supported, ready, reason };
}
