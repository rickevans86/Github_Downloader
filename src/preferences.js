'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseRepo, parseOwner } = require('./worker');

function normalizeRepo(value) {
  const { owner, repo } = parseRepo(value);
  return `${owner}/${repo}`;
}

function uniqueRepos(values) {
  const repos = new Map();
  for (const value of values) {
    const repo = normalizeRepo(value);
    if (!repos.has(repo.toLowerCase())) repos.set(repo.toLowerCase(), repo);
  }
  return [...repos.values()];
}

function uniqueOwners(values) {
  const owners = new Map();
  for (const value of values) {
    let owner;
    try { owner = parseOwner(value); } catch { continue; }
    if (!owners.has(owner.toLowerCase())) owners.set(owner.toLowerCase(), owner);
  }
  return [...owners.values()];
}

function createPreferences(file) {
  let queue = Promise.resolve();

  async function read() {
    let prefs;
    try {
      prefs = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Could not read saved preferences.');
    }
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) prefs = {};
    const repos = Array.isArray(prefs.repos) ? prefs.repos.flatMap(value => {
      try { return [normalizeRepo(value)]; } catch { return []; }
    }) : [];
    return { ...prefs, repos: uniqueRepos(repos) };
  }

  return {
    read: () => queue.then(read),
    update(change) {
      const write = queue.then(async () => {
        const prefs = await read();
        change(prefs);
        const parent = path.dirname(file);
        await fs.mkdir(parent, { recursive: true });
        const temp = await fs.mkdtemp(path.join(parent, '.preferences-'));
        try {
          const pending = path.join(temp, 'preferences.json');
          await fs.writeFile(pending, JSON.stringify(prefs, null, 2), { mode: 0o600 });
          await fs.rename(pending, file);
        } finally {
          await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
        }
        return prefs;
      });
      queue = write.catch(() => {});
      return write;
    }
  };
}

module.exports = { createPreferences, uniqueRepos, uniqueOwners };
