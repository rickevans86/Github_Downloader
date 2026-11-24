'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { openPromise } = require('yauzl');
const { runArchive } = require('../src/worker');

async function main() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'rocs-windows-'));
  try {
    const result = await runArchive({ repo: 'ReignOfComputer/RoCs-PC', folder, latestReleaseOnly: true },
      ({ stage, detail }) => { if (stage !== 'History' && stage !== 'Source') console.log(stage, detail); });
    const zip = await openPromise(result.output);
    let longest = 0;
    let mirror = false;
    try {
      for await (const entry of zip.eachEntry()) {
        if (entry.fileName.startsWith('source/')) longest = Math.max(longest, entry.fileName.slice(7).length);
        if (entry.fileName === 'git-mirror.git/HEAD') mirror = true;
      }
    } finally {
      zip.close();
    }
    assert.ok(longest >= 231, 'Expected to preserve the long repository paths');
    assert.ok(mirror, 'Expected to preserve the Git mirror');
    console.log('RoCs-PC archived successfully, including source paths up to', longest, 'characters.');
  } finally {
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
