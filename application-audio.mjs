import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { audioHelper, audioStatus } from './platform.mjs';
import { promisify } from 'node:util';
import { HttpError } from './local-services.mjs';

const exec = promisify(execFile);
const helper = audioHelper();

export function applicationAudio(transcribe) {
  let active;

  async function list() {
    if (!audioStatus().supported) return { applications: [] };
    try {
      const { stdout } = await exec(helper, ['list'], { timeout: 5000, windowsHide: true });
      return { applications: JSON.parse(stdout) };
    } catch (error) {
      if (error.code === 'ENOENT') throw new HttpError(503, 'Модуль записи приложений пока не собран.');
      throw new HttpError(503, 'Не удалось получить список запущенных приложений.');
    }
  }

  function stop(session) {
    if (!session.child || session.stopping || session.closed) return;
    session.stopping = true;
    session.child.stdin.end('\n');
    session.killTimer = setTimeout(() => session.child.kill('SIGKILL'), 5000).unref();
  }

  async function discard(session) {
    clearTimeout(session.cleanupTimer);
    stop(session);
    if (session.done) await session.done;
    if (active === session) active = undefined;
    if (session.directory) await rm(session.directory, { recursive: true, force: true });
  }

  async function start(appID, duration, signal) {
    if (!audioStatus().supported) throw new HttpError(503, 'Запись приложений недоступна на этой системе.');
    if (typeof appID !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9.-]{1,149}$/.test(appID)) {
      throw new HttpError(400, 'Выберите приложение для записи.');
    }
    if (!Number.isInteger(duration) || duration < 5 || duration > 120) {
      throw new HttpError(400, 'Укажите длительность от 5 до 120 секунд.');
    }
    if (active && (!active.closed || active.transcript)) throw new HttpError(409, 'Запись приложения уже идёт.');

    const previous = active;
    const session = { id: randomUUID(), error: '', ready: false };
    active = session;
    const abort = () => stop(session);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      if (previous) await discard(previous);
      session.directory = await mkdtemp(join(tmpdir(), 'ng-game-app-audio-'));
      session.path = join(session.directory, 'round.wav');
      if (signal?.aborted) throw new HttpError(408, 'Запуск записи отменён.');

      const child = spawn(helper, ['record', appID, session.path], { windowsHide: true });
      session.child = child;
      child.stdin.on('error', () => {});
      child.stderr.on('data', chunk => { session.error = (session.error + chunk).slice(-2000); });
      child.on('error', error => {
        session.error = error.code === 'ENOENT'
          ? 'Модуль записи приложений пока не собран.'
          : 'Не удалось запустить модуль записи приложений.';
      });
      session.done = new Promise(resolve => {
        child.once('close', code => {
          session.closed = true;
          clearTimeout(session.cutoff);
          clearTimeout(session.killTimer);
          resolve(code);
        });
      });

      const ready = await new Promise(resolve => {
        session.cutoff = setTimeout(() => {
          session.error = process.platform === 'win32' ? 'Не удалось подключиться к программе.' : 'Подтвердите в macOS разрешение на запись системного аудио и повторите.';
          stop(session);
        }, 25_000).unref();
        let output = '';
        child.stdout.on('data', chunk => {
          output = (output + chunk).slice(-100);
          if (!session.ready && /(?:^|\n)READY\r?\n/.test(output)) {
            session.ready = true;
            clearTimeout(session.cutoff);
            resolve(!session.stopping);
          }
        });
        void session.done.then(() => resolve(false));
      });
      if (!ready || signal?.aborted) {
        throw new HttpError(503, session.error.trim() || 'Не удалось начать запись приложения.');
      }
      session.cutoff = setTimeout(() => stop(session), duration * 1000 + 500).unref();
      session.cleanupTimer = setTimeout(() => { void discard(session).catch(() => {}); }, duration * 1000 + 180_000).unref();
      return { id: session.id };
    } catch (error) {
      await discard(session);
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  async function finish(id, language) {
    const session = active;
    if (!session?.ready || session.id !== id) {
      throw new HttpError(404, 'Запись приложения уже завершена или недоступна.');
    }
    if (session.transcript) return session.transcript;
    session.transcript = (async () => {
      stop(session);
      const code = await session.done;
      if (code !== 0) throw new HttpError(502, session.error.trim() || 'Запись приложения прервалась.');
      const audio = await readFile(session.path);
      if (audio.length < 1024) throw new HttpError(400, 'Приложение не передало звук. Проверьте источник и разрешение.');
      const result = await transcribe(audio, language);
      if (result.transcript) await discard(session);
      return result;
    })();
    try {
      return await session.transcript;
    } finally {
      session.transcript = undefined;
    }
  }

  async function cancel(id) {
    if (active?.id === id && !active.transcript) await discard(active);
    return { cancelled: true };
  }

  return { status: audioStatus, list, start, finish, cancel };
}
