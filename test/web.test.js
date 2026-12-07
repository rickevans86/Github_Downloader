'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { start } = require('../web/server');

test('web dashboard persists the list and schedule, and starts a selected backup', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-web-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const password = 'test-only-password';
  const inputs = [];
  const settings = {
    config: path.join(root, 'config'), backups: path.join(root, 'backups'), password,
    host: '127.0.0.1', port: 0,
    archive: async input => {
      inputs.push(input);
      return { skipped: true, releases: 0 };
    }
  };
  let app = await start(settings);
  t.after(() => app.close());
  const auth = 'Basic ' + Buffer.from('admin:' + password).toString('base64');
  const origin = () => 'http://127.0.0.1:' + app.port;
  const get = route => fetch(origin() + route, { headers: { Authorization: auth } });
  const post = (route, data, source = origin()) => fetch(origin() + '/api/' + route, {
    method: 'POST', headers: { Authorization: auth, Origin: source, 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  assert.equal((await fetch(origin() + '/')).status, 401);
  assert.match(await (await get('/')).text(), /GitHub Downloader/);
  assert.equal((await post('add', { repo: 'owner/skipped' }, 'http://elsewhere')).status, 403);
  assert.equal((await post('add', { repo: 'https://github.com/owner/first' })).status, 200);
  assert.equal((await post('add', { repo: 'owner/second' })).status, 200);
  assert.equal((await post('backup', { repos: ['owner/first'] })).status, 200);
  assert.deepEqual(inputs.map(({ repo, folder, latestReleaseOnly }) => ({ repo, folder, latestReleaseOnly })),
    [{ repo: 'owner/first', folder: settings.backups, latestReleaseOnly: true }]);
  assert.equal((await post('schedule', { enabled: true, time: '03:40' })).status, 200);
  await app.close();
  app = await start(settings);
  const state = await (await get('/api/state')).json();
  assert.deepEqual(state.repos, ['owner/first', 'owner/second']);
  assert.equal(state.schedule.time, '03:40');
  assert.equal(state.schedule.enabled, true);
});
