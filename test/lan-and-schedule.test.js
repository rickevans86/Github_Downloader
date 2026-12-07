'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { startLanServer } = require('../src/lan-server');
const { createSchedule, nextRun } = require('../src/schedule');

test('LAN page requires its access code and origin before saving a repository', async t => {
  const added = [];
  const owners = [];
  let starredCalls = 0;
  const handlers = {
    addRepo: repo => added.push(repo),
    addOwner: value => { owners.push(value); return { owner: value, added: 2, found: 2 }; },
    addStarred: () => { starredCalls++; return { added: 4, found: 7 }; }
  };
  const lan = await startLanServer(handlers, { host: '127.0.0.1' });
  t.after(lan.close);
  assert.equal(new URL(lan.url).port, '50926');
  await assert.rejects(startLanServer(handlers, { host: '127.0.0.1' }), /LAN port 50926 is already in use/);
  const page = await fetch(lan.url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Add a GitHub repository/);
  const submit = (code, origin = lan.url) => fetch(lan.url + '/repositories', {
    method: 'POST',
    headers: { Origin: origin },
    body: new URLSearchParams({ code, repo: 'Owner/Repo' })
  });
  assert.equal((await submit('wrong')).status, 403);
  assert.equal((await submit(lan.code, 'http://example.com')).status, 403);
  assert.deepEqual(added, []);
  assert.equal((await submit(lan.code)).status, 200);
  assert.deepEqual(added, ['Owner/Repo']);
  // The "add all from user" checkbox routes to addOwner instead.
  const expand = await fetch(lan.url + '/repositories', {
    method: 'POST',
    headers: { Origin: lan.url },
    body: new URLSearchParams({ code: lan.code, repo: 'rickevans86', all: '1' })
  });
  assert.equal(expand.status, 200);
  assert.match(await expand.text(), /Added 2 new repositories from rickevans86 \(2 found\)\./);
  assert.deepEqual(owners, ['rickevans86']);
  // The starred form needs no repo value and routes to addStarred.
  const stars = await fetch(lan.url + '/repositories', {
    method: 'POST',
    headers: { Origin: lan.url },
    body: new URLSearchParams({ code: lan.code, starred: '1' })
  });
  assert.equal(stars.status, 200);
  assert.match(await stars.text(), /Added 4 new starred repositories \(7 found\)\./);
  assert.equal(starredCalls, 1);
});

test('LAN additions can be allowed without a code while keeping the origin check', async t => {
  const added = [];
  const lan = await startLanServer({ addRepo: repo => added.push(repo), addOwner: () => ({ owner: 'x', added: 0, found: 0 }) },
    { host: '127.0.0.1', port: 0, allowWithoutCode: true });
  t.after(lan.close);
  assert.equal(lan.code, null);
  assert.doesNotMatch(await (await fetch(lan.url)).text(), /name="code"/);
  const submit = origin => fetch(lan.url + '/repositories', {
    method: 'POST',
    headers: { Origin: origin },
    body: new URLSearchParams({ repo: 'Owner/Repo' })
  });
  assert.equal((await submit('http://example.com')).status, 403);
  assert.deepEqual(added, []);
  assert.equal((await submit(lan.url)).status, 200);
  assert.deepEqual(added, ['Owner/Repo']);
});

test('daily schedule follows local time and defers while a backup is active', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: new Date(2026, 10, 24, 1, 59, 50) });
  assert.equal(nextRun('02:00').getHours(), 2);
  let busy = true;
  let runs = 0;
  const schedule = createSchedule(() => { runs++; }, () => !busy, assert.fail);
  t.after(schedule.close);
  schedule.configure({ enabled: true, time: '02:00' });
  t.mock.timers.tick(10000);
  assert.equal(runs, 0);
  busy = false;
  t.mock.timers.tick(5000);
  await Promise.resolve();
  assert.equal(runs, 1);
  assert.equal(new Date(schedule.status().next).getDate(), 25);
  await Promise.resolve();
  schedule.close();
  t.mock.timers.tick(86400000);
  await Promise.resolve();
  assert.equal(runs, 1);
});
