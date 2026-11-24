'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { text } = require('node:stream/consumers');
const { openPromise } = require('yauzl');

async function archivedReleaseId(file) {
  const zip = await openPromise(file);
  try {
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName !== 'release.json' || entry.uncompressedSize > 1024 * 1024) continue;
      return JSON.parse(await text(await zip.openReadStreamPromise(entry))).id;
    }
  } finally {
    zip.close();
  }
}

async function listReleaseArchives(folder) {
  const archives = new Map();
  const names = new Set();
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    names.add(entry.name.toLowerCase());
    if (!entry.isFile() || !/\.zip$/i.test(entry.name)) continue;
    const id = await archivedReleaseId(path.join(folder, entry.name)).catch(() => undefined);
    if (Number.isSafeInteger(id)) archives.set(id, entry.name);
  }
  return { archives, names };
}

function releaseFilename(tag, id, names) {
  let version = Array.from(String(tag || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_'))
    .slice(0, 60).join('').trim().replace(/[. ]+$/, '');
  if (!version) version = `release-${id}`;
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/i.test(version)) version = '_' + version;
  let filename = version + '.zip';
  for (let suffix = 1; names.has(filename.toLowerCase()); suffix++) {
    filename = `${version}-${id}${suffix > 1 ? '-' + suffix : ''}.zip`;
  }
  return filename;
}

module.exports = { listReleaseArchives, releaseFilename };
