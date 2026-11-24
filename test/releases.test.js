'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { openPromise } = require('yauzl');
const { saveReleases, zipDirectory } = require('../src/worker');

test('saves new release ZIPs and skips existing ones without requesting their assets', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-releases-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const repository = { owner: 'Owner', repo: 'Repo' };
  const routes = [];
  let releases = [{ id: 1, tag_name: 'v1' }];
  t.mock.method(globalThis, 'fetch', async url => {
    routes.push(url.pathname);
    if (url.pathname.endsWith('/releases')) return Response.json(releases);
    if (url.pathname.endsWith('/1/assets')) return Response.json([{ id: 20, name: 'setup.exe', size: 3 }]);
    if (url.pathname.endsWith('/2/assets')) return Response.json([]);
    assert.ok(url.pathname.endsWith('/assets/20'));
    const response = new Response(Buffer.from([0, 42, 255]));
    Object.defineProperty(response, 'url', { value: url.href });
    return response;
  });

  const backup = () => saveReleases(repository, folder, folder, '', () => {});
  const root = path.join(folder, 'Releases');
  const first = path.join(root, 'v1.zip');
  assert.deepEqual(await backup(), { releases: 1, skippedReleases: 0, assets: 1 });
  const original = await fs.readFile(first);
  const zip = await openPromise(first);
  const entries = [];
  try {
    for await (const entry of zip.eachEntry()) entries.push(entry.fileName);
  } finally {
    zip.close();
  }
  assert.deepEqual(entries.sort(), ['20_setup.exe', 'assets.json', 'release.json']);

  releases = [{ id: 2, tag_name: 'v2' }, { id: 1, tag_name: 'renamed' }];
  routes.length = 0;
  assert.deepEqual(await backup(), { releases: 1, skippedReleases: 1, assets: 0 });
  assert.deepEqual(routes, ['/repos/Owner/Repo/releases', '/repos/Owner/Repo/releases/2/assets']);
  assert.deepEqual((await fs.readdir(root)).sort(), ['v1.zip', 'v2.zip']);
  assert.deepEqual(await fs.readFile(first), original);
});

test('renames old release ZIPs without requesting their assets', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-legacy-release-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const root = path.join(folder, 'Releases');
  const staging = path.join(folder, 'stage');
  await fs.mkdir(root);
  await fs.mkdir(staging);
  await fs.writeFile(path.join(staging, 'release.json'), JSON.stringify({ id: 436127025 }));
  const oldFile = path.join(root, 'release-436127025.zip');
  await zipDirectory(staging, oldFile);
  const original = await fs.readFile(oldFile);
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.pathname, '/repos/Owner/Repo/releases');
    return Response.json([{ id: 436127025, tag_name: 'v1.2.3' }]);
  });
  assert.deepEqual(await saveReleases({ owner: 'Owner', repo: 'Repo' }, folder, folder, '', () => {}),
    { releases: 0, skippedReleases: 1, assets: 0 });
  assert.deepEqual(await fs.readdir(root), ['v1.2.3.zip']);
  assert.deepEqual(await fs.readFile(path.join(root, 'v1.2.3.zip')), original);
});

test('latest-only mode fetches one release and preserves earlier ZIPs', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-latest-release-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const root = path.join(folder, 'Releases');
  await fs.mkdir(root);
  const older = path.join(root, 'v1.zip');
  await fs.writeFile(older, 'older backup');
  const seen = [];
  let latestExists = true;
  t.mock.method(globalThis, 'fetch', async url => {
    seen.push(url.pathname);
    if (url.pathname.endsWith('/latest')) {
      return latestExists ? Response.json({ id: 2, tag_name: 'v2' }) : new Response(null, { status: 404 });
    }
    assert.match(url.pathname, /\/releases\/2\/assets$/);
    return Response.json([]);
  });
  const backup = () => saveReleases({ owner: 'Owner', repo: 'Repo' }, folder, folder, '', () => {}, undefined, true);
  assert.deepEqual(await backup(), { releases: 1, skippedReleases: 0, assets: 0 });
  assert.deepEqual(seen, ['/repos/Owner/Repo/releases/latest', '/repos/Owner/Repo/releases/2/assets']);
  latestExists = false;
  assert.deepEqual(await backup(), { releases: 0, skippedReleases: 0, assets: 0 });
  assert.deepEqual((await fs.readdir(root)).sort(), ['v1.zip', 'v2.zip']);
  assert.equal(await fs.readFile(older, 'utf8'), 'older backup');
});
