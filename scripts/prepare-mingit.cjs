'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const { openPromise } = require('yauzl');

const version = 'v2.56.1.windows.1';
const url = `https://github.com/git-for-windows/git/releases/download/${version}/MinGit-2.56.1-64-bit.zip`;
const expectedDigest = '4a92850b6e917da4fd010669b614b55dccf5b0ec333a534cc4be4700dfefdafd';

async function main() {
  const vendor = path.resolve(__dirname, '../vendor');
  const destination = path.join(vendor, 'git');
  await fsp.mkdir(vendor, { recursive: true });
  const temporary = await fsp.mkdtemp(path.join(vendor, '.mingit-'));
  try {
    const source = process.env.MINGIT_ARCHIVE;
    const archive = source || path.join(temporary, 'mingit.zip');
    if (!source) {
      const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!response.ok || !response.body) throw new Error(`MinGit download failed (HTTP ${response.status}).`);
      await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(archive, { flags: 'wx' }));
    }
    const hash = createHash('sha256');
    for await (const bytes of fs.createReadStream(archive)) hash.update(bytes);
    if (hash.digest('hex') !== expectedDigest) throw new Error('MinGit SHA-256 verification failed.');

    const extracted = path.join(temporary, 'git');
    await fsp.mkdir(extracted);
    const zip = await openPromise(archive, { strictFileNames: true });
    try {
      for await (const entry of zip.eachEntry()) {
        const target = path.join(extracted, entry.fileName);
        if (entry.fileName.endsWith('/')) {
          await fsp.mkdir(target, { recursive: true });
        } else {
          await fsp.mkdir(path.dirname(target), { recursive: true });
          await pipeline(await zip.openReadStreamPromise(entry), fs.createWriteStream(target, { flags: 'wx' }));
        }
      }
    } finally {
      zip.close();
    }
    await fsp.access(path.join(extracted, 'cmd', 'git.exe'));
    await fsp.access(path.join(extracted, 'LICENSE.txt'));
    await fsp.writeFile(path.join(extracted, 'THIRD_PARTY_SOURCES.txt'), [
      `Bundled, unmodified MinGit from Git for Windows ${version}`,
      `Upstream package: ${url}`,
      `Git corresponding source: https://github.com/git-for-windows/git/archive/refs/tags/${version}.tar.gz`,
      'Packaging and component source references: https://github.com/git-for-windows/build-extra',
      'Licenses for the bundled components are included in the original distribution.'
    ].join('\n') + '\n');
    await fsp.rm(destination, { recursive: true, force: true, maxRetries: 5 });
    await fsp.rename(extracted, destination);
    console.log(`Prepared verified MinGit ${version}.`);
  } finally {
    await fsp.rm(temporary, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
