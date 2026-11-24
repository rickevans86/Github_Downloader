'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { openPromise } = require('yauzl');
const { zipDirectory } = require('../src/worker');

test('ZIP contains readable working files, mirror refs, and release assets', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'downloader-test-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const staging = path.join(temp, 'stage');
  const files = new Map([
    ['source/.gitignore', 'dist/\n'],
    ['git-mirror.git/HEAD', 'ref: refs/heads/main\n'],
    ['git-mirror.git/refs/tags/v1', 'placeholder-ref\n'],
    ['releases/001_v1/release.json', '{"tag_name":"v1"}'],
    ['releases/001_v1/123_asset.bin', Buffer.from([0, 1, 2, 255])]
  ].map(([name, contents]) => [name, Buffer.from(contents)]));
  for (const [name, contents] of files) {
    const file = path.join(staging, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents);
  }
  const zipPath = path.join(temp, 'archive.part');
  await zipDirectory(staging, zipPath);
  const zip = await openPromise(zipPath);
  const actual = new Map();
  try {
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName.endsWith('/')) continue;
      const chunks = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
      actual.set(entry.fileName, Buffer.concat(chunks));
    }
  } finally {
    zip.close();
  }
  assert.deepEqual(actual, files);
});
