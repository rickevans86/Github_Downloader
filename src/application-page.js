'use strict';
const path = require('node:path');
const { fileURLToPath } = require('node:url');

function isApplicationPage(url, page, platform = process.platform) {
  try {
    const location = new URL(url);
    if (location.protocol !== 'file:' || location.search || location.hash) return false;
    const windows = platform === 'win32';
    const paths = windows ? path.win32 : path.posix;
    return paths.relative(page, fileURLToPath(location, { windows })) === '';
  } catch {
    return false;
  }
}

module.exports = { isApplicationPage };
