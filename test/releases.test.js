'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { openPromise } = require('yauzl');
const { saveReleases } = require('../src/worker');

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
  const first = path.join(root, 'release-1.zip');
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
  assert.deepEqual((await fs.readdir(root)).sort(), ['release-1.zip', 'release-2.zip']);
  assert.deepEqual(await fs.readFile(first), original);
});
