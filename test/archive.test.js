'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { listAll, parseRepo, runArchive, stamp } = require('../src/worker');
const { createPreferences, uniqueRepos } = require('../src/preferences');

test('parses supported GitHub inputs and rejects ambiguous paths', () => {
  for (const input of ['https://github.com/Owner/Repo.git/', 'git@github.com:Owner/Repo', 'Owner/Repo']) {
    assert.deepEqual(parseRepo(input), { owner: 'Owner', repo: 'Repo' });
  }
  for (const input of ['owner/..', 'owner/...git', 'https://example.com/owner/repo',
    'https://github.com/owner/repo/issues', 'https://github.com/owner/repo?key=secret',
    'https://github.com@evil.test/owner/repo', 'owner/%2e%2e', {}, null]) {
    assert.throws(() => parseRepo(input), /Enter a GitHub URL/);
  }
});

test('uses local time and zero padding for archive filenames', () => {
  assert.equal(stamp(new Date(2026, 0, 2, 3, 4)), '20260102-0304');
});

test('history and folder updates survive concurrent writes and a restart', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-test-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'preferences.json');
  await fs.writeFile(file, JSON.stringify({ repos: ['https://github.com/Owner/Repo', 'owner/repo', 'owner/..'] }));
  const prefs = createPreferences(file);
  await Promise.all([
    prefs.update(value => { value.repos = uniqueRepos([...value.repos, 'other/second']); }),
    prefs.update(value => { value.folder = folder; })
  ]);
  assert.deepEqual(await createPreferences(file).read(), { repos: ['Owner/Repo', 'other/second'], folder });
});

test('release and asset pagination follows next links on short pages', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    const first = url.searchParams.get('page') === '1';
    return Response.json([{ id: first ? 5 : 7 }], {
      headers: first ? { Link: '<https://api.github.com/example?page=2>; rel="next"' } : {}
    });
  });
  assert.deepEqual(await listAll('/repos/Owner/Repo/releases/1/assets', ''), [{ id: 5 }, { id: 7 }]);
  assert.deepEqual(calls.map(url => url.searchParams.get('page')), ['1', '2']);
});

test('authentication, rate limits, and network failures leave destination files intact', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-test-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const existing = 'Owner_Repo(20260102-0304).zip';
  await fs.writeFile(path.join(folder, existing), 'original');
  const cases = [
    [() => new Response(null, { status: 401 }), /rejected the token/],
    [() => new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), /rate limit reached/],
    [() => new Response(null, { status: 404 }), /denied access/],
    [() => { throw new Error('unexpected network failure'); }, /request failed/]
  ];
  let respond;
  t.mock.method(globalThis, 'fetch', async () => respond());
  for (const [response, message] of cases) {
    respond = response;
    await assert.rejects(runArchive({ repo: 'Owner/Repo', token: 'test_token', folder }, () => {}), message);
    assert.deepEqual(await fs.readdir(folder), [existing]);
    assert.equal(await fs.readFile(path.join(folder, existing), 'utf8'), 'original');
  }
});

test('same-minute filename collision preserves the existing archive', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 2, 3, 4) });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ full_name: 'Owner/Repo' }));
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-test-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const repositoryFolder = path.join(folder, 'Owner_Repo');
  await fs.mkdir(repositoryFolder);
  const existing = 'Owner_Repo(20260102-0304).zip';
  await fs.writeFile(path.join(repositoryFolder, existing), 'original');
  await assert.rejects(runArchive({ repo: 'owner/repo', folder }, () => {}), /already exists/);
  assert.equal(await fs.readFile(path.join(repositoryFolder, existing), 'utf8'), 'original');
});

test('cancellation propagates without publishing a ZIP', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-test-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    controller.abort(new Error('Download cancelled.'));
    signal.throwIfAborted();
  });
  await assert.rejects(runArchive({ repo: 'Owner/Repo', folder }, () => {}, controller.signal), /Download cancelled/);
  assert.deepEqual(await fs.readdir(folder), []);
});

test('creates a missing destination under an existing parent', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-test-'));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const folder = path.join(parent, 'Downloads');
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));
  await assert.rejects(runArchive({ repo: 'Owner/Repo', folder }, () => {}), /rejected the token/);
  assert.ok((await fs.stat(folder)).isDirectory());
});

test('reports a missing destination parent and a file in place of a folder', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-test-'));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const file = path.join(parent, 'file.txt');
  await fs.writeFile(file, 'original');
  await assert.rejects(runArchive({ repo: 'Owner/Repo', folder: file }, () => {}), /destination is a file/);
  const absent = path.join(parent, 'missing parent', 'Downloads');
  await assert.rejects(runArchive({ repo: 'Owner/Repo', folder: absent }, () => {}), /choose an existing folder with Browse/);
  assert.deepEqual(await fs.readdir(parent), ['file.txt']);
});
