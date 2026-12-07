'use strict';
const http = require('node:http');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { networkInterfaces } = require('node:os');
const { once } = require('node:events');

const LAN_PORT = 50926;

function accessCodeField(suffix = '') {
  return `<label for="code${suffix}">Access code</label>
<input id="code${suffix}" name="code" type="password" autocomplete="off" maxlength="24" required>`;
}

function repositoryForm(requireCode) {
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Add a GitHub repository</title>
<style>
*{box-sizing:border-box}
body{font:1rem/1.5 system-ui;color:#e2e8f0;background:#101827;margin:0;padding:clamp(1rem,5vw,2.5rem)}
main{width:100%;max-width:28rem;margin:0 auto}
h1{font-size:clamp(1.4rem,5vw,2rem);line-height:1.2;margin:0 0 1.25rem}
label{display:block;margin:1rem 0 .35rem}
input,button{font:inherit;font-size:max(16px,1rem);min-height:48px;padding:.65rem .75rem;width:100%;
  border:1px solid #64748b;border-radius:.5rem}
input{background:#192336;color:inherit}
button{margin-top:1rem;background:#93c5fd;color:#101827;font-weight:600}
:focus-visible{outline:2px solid #e2e8f0;outline-offset:3px}
#feedback{margin:0 0 1rem;color:#bbf7d0}
.check{display:flex;align-items:flex-start;gap:.5rem;margin:1rem 0 0;font-size:.95rem}
.check input{width:auto;min-height:0;margin:.15rem 0 0;flex:none}
.check span{line-height:1.3}
hr{border:none;border-top:1px solid #334155;margin:2rem 0}
.sub{color:#94a3b8;font-size:.95rem;margin:0 0 .5rem}
</style>
<main><h1>Add a GitHub repository</h1>
<form method="post" action="/repositories">
<label for="repo">GitHub repository URL or account</label>
<input id="repo" name="repo" inputmode="url" maxlength="512" autocapitalize="none" spellcheck="false" required>
<label class="check"><input type="checkbox" name="all" value="1"><span>Add every repository owned by this account (a username or organisation). Forks included; private repositories need a saved token.</span></label>
${requireCode ? accessCodeField() : ''}
<button>Add to list</button></form>
<hr>
<form method="post" action="/repositories">
<input type="hidden" name="starred" value="1">
<p class="sub">Or import every repository the saved token has starred:</p>
${requireCode ? accessCodeField('2') : ''}
<button>Add starred repos</button></form></main></html>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function privateAddress(address) {
  return /^10\.|^192\.168\.|^172\.(?:1[6-9]|2[0-9]|3[01])\./.test(address);
}

// Every usable private IPv4 address on this host, in the order the OS reports
// them. A multi-homed host (e.g. with Hyper-V virtual switches) has several;
// the caller picks which one to advertise.
function listAddresses() {
  return Object.values(networkInterfaces()).flat()
    .filter(item => item?.family === 'IPv4' && !item.internal && privateAddress(item.address))
    .map(item => item.address);
}

async function startLanServer({ addRepo, addOwner, addStarred }, { host, allowWithoutCode = false, port = LAN_PORT } = {}) {
  host ??= listAddresses()[0];
  if (!host) throw new Error('No private IPv4 network address is available.');
  const code = allowWithoutCode ? null : randomBytes(12).toString('hex');
  const expected = code === null ? null : Buffer.from(code);
  const form = repositoryForm(expected !== null);
  let origin;
  let pending = false;
  const server = http.createServer({ requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 4096 },
    async (request, response) => {
      const send = (status, content, type = 'text/plain') => {
        response.writeHead(status, {
          'Content-Type': type + '; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'same-origin'
        });
        response.end(content);
      };
      if ('http://' + request.headers.host !== origin) return send(403, 'Open the address shown in GitHub Downloader.');
      if (request.method === 'GET' && request.url === '/') return send(200, form, 'text/html');
      if (request.method !== 'POST' || request.url !== '/repositories') return send(404, 'Page not found.');
      if (request.headers.origin !== origin) return send(403, 'Submit the form from the LAN page.');
      if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers['content-type'] || '')) {
        return send(415, 'Open the LAN page and use the form.');
      }
      if (!/^\d+$/.test(request.headers['content-length'] || '') || Number(request.headers['content-length']) > 4096) {
        return send(413, 'The form submission is too large.');
      }
      try {
        let body = '';
        request.setTimeout(5000, () => request.destroy());
        request.setEncoding('utf8');
        for await (const chunk of request) body += chunk;
        const data = new URLSearchParams(body);
        if (expected) {
          const supplied = Buffer.from(data.get('code')?.trim() ?? '');
          if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
            return send(403, 'Invalid access code. Go back and enter the code shown in GitHub Downloader.');
          }
        }
        const starred = data.get('starred') === '1';
        const everything = data.get('all') === '1';
        const repo = data.get('repo');
        if (!starred && (!repo || repo.length > 512)) return send(400, 'Enter a GitHub repository URL or account.');
        if (pending) return send(409, 'Another request is being saved. Try again shortly.');
        pending = true;
        let message;
        try {
          if (starred) {
            const result = await addStarred();
            message = `Added ${result.added} new starred repositor${result.added === 1 ? 'y' : 'ies'} `
              + `(${result.found} found).`;
          } else if (everything) {
            const result = await addOwner(repo);
            message = `Added ${result.added} new repositor${result.added === 1 ? 'y' : 'ies'} from `
              + `${escapeHtml(result.owner)} (${result.found} found).`;
          } else {
            await addRepo(repo);
            message = 'Repository saved to the list.';
          }
        } finally {
          pending = false;
        }
        send(200, form.replace('<form ', `<p id="feedback" role="status">${message}</p><form `), 'text/html');
      } catch {
        if (!response.destroyed) send(400, 'Could not complete the request. Check the name or URL and the shared list.');
      }
    });
  server.maxConnections = 16;
  const listening = once(server, 'listening');
  server.listen(port, host);
  try {
    await listening;
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      throw new Error(`LAN port ${port} is already in use. Stop the other server and try again.`);
    }
    throw error;
  }
  origin = `http://${host}:${server.address().port}`;
  return { url: origin, code, host, close: () => { server.close(); server.closeAllConnections(); } };
}

module.exports = { startLanServer, listAddresses };
