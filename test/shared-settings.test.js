'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createSharedSettings } = require('../src/shared-settings');

test('copies sharing a folder see the same list and retain concurrent edits', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-shared-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const first = createSharedSettings(directory);
  const second = createSharedSettings(directory);
  const local = ['Old/Repo'];
  assert.deepEqual(await first.readRepos(local), local);
  await Promise.all([
    first.updateRepos(local, repos => [...repos, 'Owner/First']),
    second.updateRepos(local, repos => [...repos, 'Owner/Second'])
  ]);
  const expected = ['Old/Repo', 'Owner/First', 'Owner/Second'].sort();
  assert.deepEqual((await second.readRepos(['Different/Local'])).sort(), expected);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, 'repositories.json'), 'utf8')).sort(), expected);
});

test('copies read and clear the shared token without a local profile', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-shared-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const first = createSharedSettings(directory);
  const second = createSharedSettings(directory);
  assert.equal(await first.hasToken(), false);
  await first.saveToken('example-token');
  assert.equal(await second.hasToken(), true);
  assert.equal(await second.readToken(), 'example-token');
  await second.clearToken();
  assert.equal(await first.readToken(), '');
});
