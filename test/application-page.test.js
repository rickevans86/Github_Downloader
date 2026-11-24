'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { isApplicationPage } = require('../src/application-page');

test('accepts Chromium Windows file URLs for the packaged app', () => {
  const page = 'C:\\Program Files\\GitHub Downloader\\resources\\app.asar\\src\\index.html';
  assert.equal(isApplicationPage('file:///c:/Program%20Files/GitHub%20Downloader/resources/app.asar/src/index.html', page, 'win32'), true);
  assert.equal(isApplicationPage("file:///C%3A/Program%20Files/GitHub%20Downloader/resources/app.asar/src/index.html", page, "win32"), true);
  assert.equal(isApplicationPage('file:///C:/Program%20Files/GitHub%20Downloader/resources/app.asar/src/index.html', page, 'win32'), true);
});

test('rejects different files, servers, and non-file URLs', () => {
  const page = 'C:\\app\\index.html';
  for (const url of ['file:///C:/other/index.html', 'file:///D:/app/index.html',
    'file://server/app/index.html', 'file:///C:/app/index.html?other',
    'file:///C:/app/index.html#other', 'https://example.com/app/index.html']) {
    assert.equal(isApplicationPage(url, page, 'win32'), false, url);
  }
  assert.equal(isApplicationPage('file:///app/index.html', '/app/index.html', 'linux'), true);
  assert.equal(isApplicationPage('file:///App/index.html', '/app/index.html', 'linux'), false);
});
