'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, timingSafeEqual } = require('node:crypto');
const { createPreferences, uniqueRepos } = require('../src/preferences');
const { createSharedSettings } = require('../src/shared-settings');
const { createSchedule } = require('../src/schedule');
const { runArchive, listOwnerRepos, listStarredRepos } = require('../src/worker');

const MAX_REPOS = 1000;
const DAILY_TIME = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const digest = value => createHash('sha256').update(value).digest();

async function start({ config, backups, password, port = 50926, host = '0.0.0.0', archive = runArchive }) {
  if (typeof password !== 'string' || password.length < 12 || !/^[!-~]+$/.test(password)) {
    throw new Error('Set WEB_PASSWORD to at least 12 printable, non-space ASCII characters.');
  }
  await fs.mkdir(config, { recursive: true });
  await fs.mkdir(backups, { recursive: true });
  const prefs = createPreferences(path.join(config, 'web-preferences.json'));
  const shared = createSharedSettings(config);
  const expected = digest('Basic ' + Buffer.from('admin:' + password).toString('base64'));
  let current;
  let status = { running: false, stage: 'Ready', results: [] };
  const assets = new Map(await Promise.all([
    ['/', 'index.html', 'text/html'], ['/app.js', 'app.js', 'text/javascript'], ['/style.css', 'style.css', 'text/css']
  ].map(async ([route, name, type]) => [route, [await fs.readFile(path.join(__dirname, name)), type]])));

  async function token() {
    const file = process.env.GITHUB_TOKEN_FILE;
    if (file) return (await fs.readFile(file, 'utf8')).trim();
    return shared.readToken();
  }

  async function add(repos) {
    return shared.updateRepos([], saved => {
      const merged = uniqueRepos([...saved, ...repos]);
      if (merged.length > MAX_REPOS) throw new Error('The saved list can hold up to 1,000 repositories.');
      return merged;
    });
  }

  function begin(repos, latestReleaseOnly) {
    if (current) throw new Error('A backup is already running.');
    if (!repos.length || repos.length > MAX_REPOS) throw new Error('Select between 1 and 1,000 saved repositories.');
    const controller = new AbortController();
    current = controller;
    status = { running: true, stage: 'Starting backup', results: [], total: repos.length };
    return (async () => {
      try {
        const credential = await token();
        for (const repo of repos) {
          if (controller.signal.aborted) break;
          status.stage = 'Checking repository';
          status.repo = repo;
          status.detail = '';
          try {
            const result = await archive({ repo, folder: backups, token: credential, latestReleaseOnly },
              ({ stage, detail }) => Object.assign(status, { stage, detail }), controller.signal);
            status.results.push({ repo, ok: true, filename: result.filename, skipped: result.skipped, releases: result.releases });
          } catch (error) {
            if (controller.signal.aborted) break;
            status.results.push({ repo, ok: false, error: error.message });
          }
        }
        status.stage = controller.signal.aborted ? 'Cancelled' :
          status.results.some(item => !item.ok) ? 'Completed with errors' : 'Complete';
      } catch {
        status.stage = 'Could not read the GitHub token';
      } finally {
        status.running = false;
        status.repo = '';
        status.detail = '';
        current = undefined;
      }
    })();
  }

  const schedule = createSchedule(async () => {
    const repos = await shared.readRepos([]);
    if (!repos.length) {
      status = { running: false, stage: 'Scheduled backup skipped: no saved repositories', results: [] };
      return;
    }
    if (current) throw new Error('A manual backup started while the schedule was loading.');
    await begin(repos, true);
  }, () => !current, error => {
    if (!current) status = { running: false, stage: 'Scheduled backup failed', detail: error.message, results: [] };
  });
  const saved = (await prefs.read()).schedule;
  if (typeof saved?.time === 'string' && DAILY_TIME.test(saved.time)) schedule.configure(saved);

  const server = http.createServer({ requestTimeout: 15000, headersTimeout: 5000 }, async (req, res) => {
    const respond = (statusCode, data, type = 'application/json', headers = {}) => {
      res.writeHead(statusCode, {
        ...headers, 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
        'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
      });
      res.end(type === 'application/json' ? JSON.stringify(data) : data);
    };
    if (!timingSafeEqual(digest(req.headers.authorization || ''), expected)) {
      return respond(401, { error: 'Sign in as admin.' }, 'application/json', { 'WWW-Authenticate': 'Basic realm="GitHub Downloader"' });
    }
    const route = req.url;
    if (req.method === 'GET' && assets.has(route)) {
      const [data, type] = assets.get(route);
      return respond(200, data, type);
    }
    try {
      if (req.method === 'GET' && route === '/api/state') {
        return respond(200, { repos: await shared.readRepos([]), status, schedule: schedule.status() });
      }
      if (req.method !== 'POST' || !route.startsWith('/api/')) return respond(404, { error: 'Not found.' });
      if (req.headers.origin !== 'http://' + req.headers.host && req.headers.origin !== 'https://' + req.headers.host) {
        return respond(403, { error: 'Open the dashboard directly to make changes.' });
      }
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
        return respond(415, { error: 'Expected JSON.' });
      }
      let body = '';
      for await (const chunk of req.setEncoding('utf8')) {
        body += chunk;
        if (body.length > 180000) return respond(413, { error: 'Request too large.' });
      }
      const input = JSON.parse(body);
      switch (route) {
        case '/api/add': await add([input.repo]); break;
        case '/api/remove': {
          const [repo] = uniqueRepos([input.repo]);
          await shared.updateRepos([], repos => repos.filter(item => item.toLowerCase() !== repo.toLowerCase()));
          break;
        }
        case '/api/import-owner': await add((await listOwnerRepos(input.owner, await token())).repos); break;
        case '/api/import-starred': await add(await listStarredRepos(await token())); break;
        case '/api/backup': {
          const repos = await shared.readRepos([]);
          if (input.repos !== undefined && !Array.isArray(input.repos)) throw new Error('Invalid repository selection.');
          const selected = input.repos === undefined ? null : new Set(uniqueRepos(input.repos).map(repo => repo.toLowerCase()));
          begin(selected ? repos.filter(repo => selected.has(repo.toLowerCase())) : repos, input.latestOnly !== false);
          break;
        }
        case '/api/cancel': current?.abort(new Error('Backup cancelled.')); break;
        case '/api/schedule': {
          if (typeof input.enabled !== 'boolean' || !DAILY_TIME.test(input.time)) throw new Error('Choose a valid daily backup time.');
          const value = { enabled: input.enabled, time: input.time };
          await prefs.update(settings => { settings.schedule = value; });
          schedule.configure(value);
          break;
        }
        default: return respond(404, { error: 'Not found.' });
      }
      return respond(200, { ok: true });
    } catch (error) {
      if (!res.destroyed) respond(400, { error: error.message });
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
  } catch (error) {
    schedule.close();
    throw error;
  }
  return {
    port: server.address().port,
    close() {
      schedule.close();
      current?.abort(new Error('Server is shutting down.'));
      return new Promise(resolve => server.close(resolve));
    }
  };
}

module.exports = { start };

if (require.main === module) {
  start({ config: process.env.CONFIG_DIR || '/config', backups: process.env.BACKUP_DIR || '/backups',
    password: process.env.WEB_PASSWORD })
    .then(server => {
      console.log('GitHub Downloader web app listening on port %d', server.port);
      process.once('SIGTERM', () => server.close());
      process.once('SIGINT', () => server.close());
    }).catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
