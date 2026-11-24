'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function waitForPage(profile, child) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) throw new Error('Packaged Electron exited before loading its page.');
    const targets = await (async () => {
      const [port] = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
      const response = await fetch(`http://127.0.0.1:${Number(port)}/json/list`, { signal: AbortSignal.timeout(1000) });
      return response.json();
    })().catch(() => []);
    const page = targets.find(target => target.type === 'page' && target.url.endsWith('/src/index.html'));
    if (page) return page;
    await delay(250);
  }
  throw new Error('Timed out waiting for the packaged Electron page.');
}

async function checkPackagedApp(page, executable, profile) {
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
    const reply = once(socket, 'message', { signal: AbortSignal.timeout(180000) });
    socket.send(JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: {
        expression: `(async () => {
          const before = await window.downloader.loadPreferences();
          const backup = await window.downloader.archiveMany({
            repos: ['octocat/Hello-World'], token: '', useSavedToken: false, latestReleaseOnly: true
          });
          const reset = await window.downloader.resetFolder();
          const schedule = await window.downloader.saveSchedule({ enabled: true, time: '23:59' });
          const after = await window.downloader.loadPreferences();
          return { before: before.folder, reset, after: after.folder, schedule, saved: after.schedule, backup,
            latestOnly: document.getElementById('latest-release-only').checked,
            lanNoCode: document.getElementById('lan-no-code').checked };
        })()`,
        awaitPromise: true,
        returnByValue: true
      }
    }));
    const [message] = await reply;
    const { result, error } = JSON.parse(message.data);
    assert.ok(!error, JSON.stringify(error));
    assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
    const defaultFolder = path.join(path.dirname(executable), 'Downloads');
    assert.equal(result.result.value.before, path.join(profile, 'Custom'));
    assert.equal(result.result.value.reset, defaultFolder);
    assert.equal(result.result.value.after, defaultFolder);
    assert.equal(result.result.value.latestOnly, true);
    assert.equal(result.result.value.schedule.enabled, true);
    assert.equal(result.result.value.schedule.time, '23:59');
    assert.deepEqual(result.result.value.saved, result.result.value.schedule);
    assert.equal(result.result.value.lanNoCode, false);
    const [backup] = result.result.value.backup.results;
    assert.ok(backup?.ok, backup?.error);
    assert.ok((await fs.stat(backup.output)).isFile());
    console.log('Packaged Windows app backed up a repository with system Git absent from PATH.');
  } finally {
    socket.close();
  }
}

async function main() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'gh-downloader-smoke-'));
  const executable = path.resolve('dist/win-unpacked/GitHub Downloader.exe');
  await fs.access(executable);
  await fs.writeFile(path.join(profile, 'preferences.json'), JSON.stringify({
    folder: path.join(profile, 'Custom')
  }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'));
  env.Path = path.join(process.env.SystemRoot, 'System32');
  const child = spawn(executable, [
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--disable-gpu'
  ], { stdio: 'inherit', windowsHide: true, env });
  try {
    await once(child, 'spawn');
    await checkPackagedApp(await waitForPage(profile, child), executable, profile);
  } finally {
    if (child.exitCode === null && child.pid) {
      const exit = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
      child.kill();
      await exit;
    }
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
