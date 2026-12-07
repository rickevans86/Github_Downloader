'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const lockfile = require('proper-lockfile');
const { uniqueRepos, uniqueOwners } = require('./preferences');

async function replaceFile(file, value) {
  try {
    const temporary = await fs.mkdtemp(path.join(path.dirname(file), '.settings-'));
    try {
      const pending = path.join(temporary, 'pending');
      await fs.writeFile(pending, value, { mode: 0o600 });
      await fs.rename(pending, file);
    } finally {
      await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
    }
  } catch {
    throw new Error(`Could not save ${path.basename(file)} beside the app. Check write access to that folder.`);
  }
}

function createSharedSettings(directory) {
  const repoFile = path.join(directory, 'repositories.json');
  const ownerFile = path.join(directory, 'owners.json');
  const starredSyncFile = path.join(directory, 'sync-starred.json');
  const tokenFile = path.join(directory, 'github-token.txt');

  async function readRepos(fallback) {
    try {
      const data = JSON.parse(await fs.readFile(repoFile, 'utf8'));
      if (!Array.isArray(data)) throw new Error('Expected a repository list.');
      return uniqueRepos(data);
    } catch (error) {
      if (error.code === 'ENOENT') return fallback;
      throw new Error('Could not read repositories.json beside the app. Check file access and that it contains a valid repository list.');
    }
  }

  async function readOwners(fallback = []) {
    try {
      const data = JSON.parse(await fs.readFile(ownerFile, 'utf8'));
      if (!Array.isArray(data)) throw new Error('Expected an owner list.');
      return uniqueOwners(data);
    } catch (error) {
      if (error.code === 'ENOENT') return fallback;
      throw new Error('Could not read owners.json beside the app. Check file access and that it contains a valid list.');
    }
  }

  async function withLock(file, label, run) {
    let release;
    try {
      release = await lockfile.lock(file, {
        realpath: false,
        retries: { retries: 6, minTimeout: 100, maxTimeout: 1000 }
      });
    } catch {
      throw new Error(`Could not lock the shared ${label}. Check write access or retry after another copy finishes saving.`);
    }
    try {
      return await run();
    } finally {
      await release();
    }
  }

  async function readStarredSync() {
    try {
      return JSON.parse(await fs.readFile(starredSyncFile, 'utf8')) === true;
    } catch {
      return false;
    }
  }

  return {
    readRepos,
    readOwners,
    readStarredSync,
    async setStarredSync(enabled) {
      await replaceFile(starredSyncFile, JSON.stringify(Boolean(enabled)) + '\n');
      return Boolean(enabled);
    },
    updateRepos(fallback, change) {
      return withLock(repoFile, 'repository list', async () => {
        const repos = change(await readRepos(fallback));
        await replaceFile(repoFile, JSON.stringify(repos, null, 2) + '\n');
        return repos;
      });
    },
    updateOwners(fallback, change) {
      return withLock(ownerFile, 'owner list', async () => {
        const owners = uniqueOwners(change(await readOwners(fallback)));
        await replaceFile(ownerFile, JSON.stringify(owners, null, 2) + '\n');
        return owners;
      });
    },
    async hasToken() {
      try {
        return (await fs.stat(tokenFile)).isFile();
      } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw new Error('Could not check github-token.txt beside the app.');
      }
    },
    async readToken() {
      let token;
      try {
        token = (await fs.readFile(tokenFile, 'utf8')).trim();
      } catch (error) {
        if (error.code === 'ENOENT') return '';
        throw new Error('Could not read github-token.txt beside the app.');
      }
      if (!/^[!-~]{1,4096}$/.test(token)) throw new Error('github-token.txt does not contain a valid token.');
      return token;
    },
    saveToken: token => replaceFile(tokenFile, token + '\n'),
    async clearToken() {
      try {
        await fs.rm(tokenFile, { force: true });
      } catch {
        throw new Error('Could not delete github-token.txt beside the app. Check write access.');
      }
    }
  };
}

module.exports = { createSharedSettings };
