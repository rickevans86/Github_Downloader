'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { listOwnerRepos, parseOwner } = require('../src/worker');

test('parseOwner accepts a bare name, a profile URL and an owner/repo value', () => {
  assert.equal(parseOwner('rickevans86'), 'rickevans86');
  assert.equal(parseOwner('https://github.com/rickevans86'), 'rickevans86');
  assert.equal(parseOwner('rickevans86/Github_Downloader'), 'rickevans86');
  assert.throws(() => parseOwner(''));
  assert.throws(() => parseOwner('-bad'));
});

test('lists every owned repository (private and forks included) when the token owns the account', async t => {
  const routes = [];
  t.mock.method(globalThis, 'fetch', async url => {
    routes.push(url.pathname + url.search);
    if (url.pathname === '/user') return Response.json({ login: 'RickEvans86' });
    if (url.pathname === '/user/repos') {
      return Response.json([
        { full_name: 'RickEvans86/public-app', owner: { login: 'RickEvans86' }, fork: false },
        { full_name: 'RickEvans86/secret', owner: { login: 'RickEvans86' }, private: true, fork: false },
        { full_name: 'RickEvans86/forked-lib', owner: { login: 'RickEvans86' }, fork: true }
      ]);
    }
    throw new Error(`unexpected route ${url.pathname}`);
  });

  const result = await listOwnerRepos('rickevans86', 'tok_self');
  assert.equal(result.owner, 'RickEvans86');
  assert.deepEqual(result.repos, ['RickEvans86/public-app', 'RickEvans86/secret', 'RickEvans86/forked-lib']);
  // Used the authenticated-owner endpoint, so private repos are included.
  assert.ok(routes.some(route => route.startsWith('/user/repos?affiliation=owner')));
});

test('falls back to the public user endpoint when the token is for a different account', async t => {
  const routes = [];
  t.mock.method(globalThis, 'fetch', async url => {
    routes.push(url.pathname);
    if (url.pathname === '/user') return Response.json({ login: 'someoneelse' });
    if (url.pathname === '/users/octocat/repos') {
      return Response.json([
        { full_name: 'octocat/Hello-World', owner: { login: 'octocat' }, fork: false },
        { full_name: 'other/not-owned', owner: { login: 'other' }, fork: false }
      ]);
    }
    throw new Error(`unexpected route ${url.pathname}`);
  });

  const result = await listOwnerRepos('octocat', 'tok_other');
  assert.equal(result.owner, 'octocat');
  // Only repositories actually owned by the target are kept.
  assert.deepEqual(result.repos, ['octocat/Hello-World']);
  assert.ok(routes.includes('/users/octocat/repos'));
});

test('listStarredRepos returns the token account\'s starred repositories', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname === '/user/starred') {
      return Response.json([
        { full_name: 'torvalds/linux' },
        { full_name: 'rust-lang/rust' }
      ]);
    }
    throw new Error(`unexpected route ${url.pathname}`);
  });
  const { listStarredRepos } = require('../src/worker');
  assert.deepEqual(await listStarredRepos('tok'), ['torvalds/linux', 'rust-lang/rust']);
  await assert.rejects(listStarredRepos(''), /token is required/);
});
