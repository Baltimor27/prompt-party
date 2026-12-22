import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, copyFile, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

export const root = new URL('../', import.meta.url);
export const jpeg = (await readFile(new URL('assets/demo.jpg', root))).toString('base64');
export const image = 'data:image/jpeg;base64,' + jpeg;
export const key = 'synthetic-key-123456';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

export async function game(t, { withUI = false } = {}) {
  const mock = { calls: [], verdict: { scene: 90, layout: 60, appearance: 40, verdict: 'ok' },
    prepare: { hasDescription: true, prompt: 'picture', violations: [] }, bytes: jpeg };
  const proxy = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/models') {
      mock.checks = (mock.checks || 0) + 1;
      mock.checkAuth = req.headers.authorization;
      res.writeHead(mock.error || 200, { 'content-type': 'application/json' });
      return res.end('{"data":[]}');
    }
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
  if (withUI) {
    for (const name of ['app.js', 'styles.css', 'index.html', 'assets/original.jpg', 'assets/demo.jpg']) {
      const file = join(dir, name);
      await mkdir(dirname(file), { recursive: true });
      await copyFile(new URL(name, root), file);
    }
  }
  const bin = join(dir, 'mock-cli');
  if (!withUI && process.platform !== 'win32') {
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
  // Never connect to a different process if the port has been taken.
  const [line] = await Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(() => { throw Error('server exited'); }),
  ]);
  assert.match(String(line), new RegExp('localhost:' + port));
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
