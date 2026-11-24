'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { openPromise } = require('yauzl');
const { runArchive } = require('../src/worker');

async function main() {
  const token = process.env.BACKUP_TEST_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  assert.ok(token && repo, 'The backup smoke test needs the workflow repository and read token.');
  delete process.env.BACKUP_TEST_TOKEN;
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'gh-downloader-backup-'));
  try {
    const result = await runArchive({ repo, token, folder: path.join(folder, 'New destination') }, ({ stage }) => console.log(stage));
    const zip = await openPromise(result.output);
    const names = new Set();
    try {
      for await (const entry of zip.eachEntry()) names.add(entry.fileName);
    } finally {
      zip.close();
    }
    assert.equal(path.dirname(result.output), path.join(folder, 'New destination', repo.replace('/', '_')), 'Repository ZIP is in its repository folder');
    assert.ok((await fs.stat(path.join(result.folder, 'Releases'))).isDirectory());
    assert.ok(![...names].some(name => name.startsWith('releases/')));
    assert.ok(names.has('source/package.json'));
    assert.ok(names.has('git-mirror.git/HEAD'));
    const again = await runArchive({ repo, token, folder: path.join(folder, 'New destination') }, () => {});
    assert.equal(again.skipped, true, 'An unchanged repository is skipped');
    assert.equal(again.output, undefined);
    assert.deepEqual((await fs.readdir(result.folder)).filter(name => name.endsWith('.zip')), [result.filename]);
    console.log('Authorized repository backup contains the working files and Git mirror. An unchanged repeat was skipped.');
  } finally {
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
