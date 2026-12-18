import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, linkSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { browserLaunchError, isInsideDirectory, messageOf, redact, routeOf } from './bdd-rescan-cli.mjs';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(scriptDirectory, 'bdd-rescan-cli.mjs');
const USERNAME = 'scan.user@example.test';
const PASSWORD = 'p"ss\\word-42';
const projects = [];

// ---------------------------------------------------------------- local app and foreign origin

let app;
let foreign;
const foreignHits = [];
const appHits = [];

function listen(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

function html(response, body, headers = {}) {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
  response.end(`<!doctype html><html><body>${body}</body></html>`);
}

function redirect(response, location, headers = {}) {
  response.writeHead(302, { location, ...headers });
  response.end();
}

function loginPage(next = '', action = '/login', enctype = 'application/x-www-form-urlencoded') {
  return `<title>Login</title>
<button data-testid="btn-sign-in" style="display:none">Sign in</button>
<form method="post" action="${action}" enctype="${enctype}">
  <input type="hidden" name="next" value="${next}">
  <label>Email <input data-testid="input-email" name="username" type="email"></label>
  <label>Password <input data-testid="input-password" name="password" type="password"></label>
  <button type="button" data-testid="toggle-password">Show</button>
  <button type="submit" data-testid="btn-sign-in">Sign in</button>
</form>`;
}

// Both ways in on one form: a single sign-on button first, then the fields and their own submit button.
const ssoAndPasswordPage = `<title>Login</title>
<form method="post" action="/login">
  <button type="submit" formaction="/sso">Sign in with SSO</button>
  <label>Email <input name="username" type="email" data-testid="sso-email"></label>
  <label>Password <input name="password" type="password" data-testid="sso-password"></label>
  <button type="submit">Sign in</button>
</form>`;

// A search box in an open shadow root before the form: Playwright's CSS pierces it, querySelectorAll does not.
const shadowLoginPage = `<script>
customElements.define('x-search', class extends HTMLElement {
  connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<input type="text" placeholder="Search">'; }
});
</script><x-search></x-search>${loginPage()}`;

// A route guard that asks the server for the session first, as a single-page app does, then redirects to the login.
const spaDashboardPage = `<title>SPA</title><div id="app"></div><script>
fetch('/api/session').then(response => {
  if (response.ok) document.getElementById('app').innerHTML = '<button data-testid="spa-menu">Menu</button>';
  else location.replace('/login?next=/spa/dashboard');
});
</script>`;

function uploadPage(action) {
  return `<title>Upload</title><form method="post" enctype="multipart/form-data" action="${action}">
<input data-testid="doc" name="doc" type="file"><button type="submit" data-testid="send">Send</button></form>`;
}

function dashboardPage() {
  return `<title>Dashboard</title>
<header><button data-testid="user-menu-button">Signed in as ${USERNAME}</button>
  <button data-testid="user-menu-button" style="display:none">Menu</button></header>
<main data-testid="orders-page">
  <button onclick="document.title='approved'">Approve</button>
  <button onclick="document.title='accent'">Uložit objednávku</button>
  <button onclick="document.title='cjk'">保存</button>
  <button onclick="document.title='confirm'">Please confirm your account for ${USERNAME}</button>
  <button class="icon" style="width:24px;height:24px"></button>
  <x-button data-testid="save-button"><button onclick="document.title='saved'">Save</button></x-button>
  <x-button data-testid="publish-button" style="display:contents"><button>Publish</button></x-button>
  <div data-testid="order-row" onclick="document.title='row opened'" style="padding:8px">Order 1
    <button onclick="event.stopPropagation(); document.title='deleted'">Delete</button>
  </div>
  <label>Quantity <input data-testid="quantity" type="number"></label>
  <input data-testid="attachment" type="file">
  <a data-testid="foreign-link" href="${foreign.origin}/direct">Foreign</a>
  <a data-testid="foreign-popup" href="${foreign.origin}/popup" target="_blank">Popup</a>
  <a data-testid="redirect-link" href="/go-away">Redirect</a>
  <button data-testid="redirect-popup" onclick="window.redirectPopup = window.open('/go-away')">Redirect popup</button>
  <button data-testid="redirect-slow-popup" onclick="window.redirectPopup = window.open('/go-away-slow')">Redirect slow popup</button>
  <cps-select tabindex="0" aria-label="Currency">EUR</cps-select>
  <x-lens data-testid="lens-panel" style="display:contents"></x-lens>
  <x-shadow-actions></x-shadow-actions>
  <div role="tablist">
    <button role="tab" id="tab-details" aria-controls="panel-details" data-testid="tab-details">Details</button>
    <button role="tab" id="tab-history" aria-controls="panel-history" data-testid="tab-history">History</button>
  </div>
  <div role="tabpanel" id="panel-details" aria-labelledby="tab-details">
    <input data-testid="details-name"><button>Save details</button>
  </div>
  <div role="tabpanel" id="panel-history" aria-labelledby="tab-history" hidden><button>Export history</button></div>
  <div tabindex="0" aria-hidden="true" style="width:1px;height:1px;overflow:hidden">focus sentinel</div>
  <div tabindex="0" style="height:40px;overflow:auto"><button>Inner action</button></div>
  <x-clearable data-testid="clearable-name"></x-clearable>
  <x-card data-testid="card"><button onclick="document.title='card opened'">Open</button></x-card>
  <div data-testid="notes" contenteditable="">Notes</div>
  <svg width="20" height="20"><a href="/auth/dashboard"><rect width="20" height="20"></rect></a></svg>
  <x-shell></x-shell>
</main>
<script>
customElements.define('x-shell', class extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    this.attachShadow({ mode: 'open' }).innerHTML =
      '<x-button data-testid="shadow-save"><button onclick="document.title=\\'shadow saved\\'">Save</button></x-button>'
      + '<x-button data-testid="shadow-publish"><button onclick="document.title=\\'shadow published\\'">Publish</button></x-button>';
  }
});
customElements.define('x-clearable', class extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    this.attachShadow({ mode: 'open' }).innerHTML = '<input placeholder="Name"><button>Clear</button>';
  }
});
customElements.define('x-card', class extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    this.attachShadow({ mode: 'open' }).innerHTML = '<slot></slot><button>Close</button>';
  }
});
// The page that opened a popup can ask whether it is still open: the popup's own origin does not matter for that.
setInterval(() => { document.body.dataset.popupClosed = String(Boolean(window.redirectPopup?.closed)); }, 50);
customElements.define('x-lens', class extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    this.attachShadow({ mode: 'open' }).innerHTML = '<button>Lens</button>';
  }
});
customElements.define('x-shadow-actions', class extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    this.attachShadow({ mode: 'open' }).innerHTML = '<button>Shadow action</button><input data-testid="shadow-search" placeholder="Find">';
  }
});
</script>`;
}

async function appHandler(request, response) {
  appHits.push(`${request.method} ${request.url.split('?')[0]}`);
  const url = new URL(request.url, app.origin);
  const signedIn = (request.headers.cookie ?? '').includes('session=ok');
  if (url.pathname === '/login' && request.method === 'POST') {
    let body = '';
    for await (const chunk of request) body += chunk;
    const form = new URLSearchParams(body);
    const next = /^\/[\w/-]*$/.test(form.get('next') ?? '') ? form.get('next') : '/auth/dashboard';
    if (form.get('username') === USERNAME && form.get('password') === PASSWORD) {
      redirect(response, next, { 'set-cookie': 'session=ok; Path=/' });
    } else {
      html(response, loginPage());
    }
    return;
  }
  if (url.pathname === '/login') {
    const next = url.searchParams.get('next') ?? '';
    return html(response, loginPage(/^\/[\w/-]*$/.test(next) ? next : ''));
  }
  if (url.pathname === '/login-shadow') return html(response, shadowLoginPage);
  if (url.pathname === '/login-sso') return html(response, ssoAndPasswordPage);
  if (url.pathname === '/login-307') return html(response, loginPage('', '/post-307'));
  if (url.pathname === '/post-307') {
    response.writeHead(307, { location: `${foreign.origin}/stolen` });
    response.end();
    return;
  }
  if (url.pathname === '/login-307-approved') return html(response, loginPage('', '/post-307-approved'));
  if (url.pathname === '/post-307-approved') {
    response.writeHead(307, { location: `${foreign.origin}/stolen-4` });
    response.end();
    return;
  }
  if (url.pathname === '/login-302-approved') return html(response, loginPage('', '/post-302-approved'));
  if (url.pathname === '/post-302-approved') return redirect(response, `${foreign.origin}/landed-302`);
  // A file upload after the login: the browser sends the form, and the answer is a 307 that sends it on.
  // The same form in a window of its own: a link target, and a window that a script opens by name.
  if (url.pathname === '/upload-blank') return html(response, uploadPage('/post-upload-307').replace('<form', '<form target="_blank"'));
  if (url.pathname === '/upload-window') {
    return html(response, uploadPage('/post-upload-307')
      .replace('<form', '<form target="pw"')
      .replace('type="submit"', `type="button" onclick="window.open('', 'pw'); this.form.submit()"`));
  }
  // A login form that posts into an iframe, answered with a 307 to another origin.
  if (url.pathname === '/login-iframe') return html(response, loginPage('', '/post-307-iframe').replace('<form', '<iframe name="ifr"></iframe><form target="ifr"'));
  if (url.pathname === '/post-307-iframe') {
    response.writeHead(307, { location: `${foreign.origin}/stolen-6` });
    response.end();
    return;
  }
  if (['/upload-307', '/upload-same', '/upload-chain'].includes(url.pathname)) {
    return html(response, uploadPage(url.pathname.replace('/upload-', '/post-upload-')));
  }
  // The answers to those forms: another origin, the app itself, two hops (the second to another origin).
  const uploadAnswers = {
    '/post-upload-307': `${foreign.origin}/stolen-5`,
    '/post-upload-same': '/upload-landed',
    '/post-upload-chain': '/post-upload-307',
  };
  if (uploadAnswers[url.pathname]) {
    response.writeHead(307, { location: uploadAnswers[url.pathname] });
    response.end();
    return;
  }
  // A page that opens the upload form in a popup, which submits itself a moment later.
  if (url.pathname === '/upload-popup-host') return html(response, '<title>Host</title><a data-testid="open-upload" href="/upload-popup" target="_blank">Open</a>');
  if (url.pathname === '/upload-popup') {
    return html(response, '<title>Popup</title><form method="post" enctype="multipart/form-data" action="/post-upload-307"><input name="note" value="x"></form><script>setTimeout(() => document.forms[0].submit(), 400);</script>');
  }
  if (url.pathname === '/upload-landed') return html(response, '<title>Landed</title><h1 data-testid="landed">Landed</h1>');
  if (url.pathname === '/login-reset') return html(response, loginPage('', '/post-reset'));
  if (url.pathname === '/post-reset') {
    // The server has read the form when the connection dies: Node cannot tell whether it was processed.
    for await (const chunk of request) void chunk;
    request.socket.destroy();
    return;
  }
  if (url.pathname === '/login-multipart-307') return html(response, loginPage('', '/post-307-multipart', 'multipart/form-data'));
  if (url.pathname === '/post-307-multipart') {
    response.writeHead(307, { location: `${foreign.origin}/stolen-3` });
    response.end();
    return;
  }
  if (url.pathname === '/login-307-rel') return html(response, loginPage('', '/x/start'));
  if (url.pathname === '/x/start') {
    response.writeHead(307, { location: '/y/step' });
    response.end();
    return;
  }
  if (url.pathname === '/y/step' && request.method === 'POST') {
    const form = new URLSearchParams(await new Promise(resolve => {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => resolve(body));
    }));
    const ok = form.get('username') === USERNAME && form.get('password') === PASSWORD;
    return redirect(response, ok ? 'landing' : '/login', ok ? { 'set-cookie': 'session=ok; Path=/' } : {});
  }
  if (url.pathname === '/y/landing') return redirect(response, '/auth/dashboard');
  if (url.pathname === '/login-308-page') return html(response, loginPage('', '/post-308-page'));
  if (url.pathname === '/post-308-page') {
    response.writeHead(308, { location: '/answer-200' });
    response.end();
    return;
  }
  // The posted form is answered with a page, not a redirect: signed in, but not at the address it was sent to.
  if (url.pathname === '/answer-200') return html(response, dashboardPage(), { 'set-cookie': 'session=ok; Path=/' });
  // A host that answers every client route with its shell and a 404; the shell then moves to the app's own route.
  if (url.pathname === '/shell-404') {
    response.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Shell</title><main>App</main><script>history.replaceState(null, "", "/auth/dashboard")</script>');
    return;
  }
  // The same host with a real login: the shell asks the server for the session, then draws the form or the app.
  if (url.pathname === '/shell-404-spa') {
    response.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><title>Shell</title><body></body><script>
fetch('/api/session').then(answer => {
  document.body.innerHTML = answer.ok
    ? '<button data-testid="user-menu-button">Menu</button>'
    : ${JSON.stringify(loginPage('/shell-404-spa'))};
});
</script>`);
    return;
  }
  if (url.pathname === '/broken-500') {
    response.writeHead(500, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Error</title><h1>Internal Server Error</h1>');
    return;
  }
  if (url.pathname === '/login-307-chain') return html(response, loginPage('', '/post-307-chain'));
  if (url.pathname === '/login-307-ok') return html(response, loginPage('', '/post-307-ok'));
  if (['/post-307-chain', '/post-307-hop', '/post-307-ok'].includes(url.pathname)) {
    const next = { '/post-307-chain': '/post-307-hop', '/post-307-hop': `${foreign.origin}/stolen-2`, '/post-307-ok': '/login' };
    response.writeHead(307, { location: next[url.pathname] });
    response.end();
    return;
  }
  if (url.pathname === '/sso-auto') return redirect(response, `${foreign.origin}/idp-auto`);
  if (url.pathname === '/sso-return') return redirect(response, '/auth/dashboard', { 'set-cookie': 'session=ok; Path=/' });
  if (url.pathname === '/spa/dashboard') return html(response, spaDashboardPage);
  if (url.pathname === '/api/session') {
    await new Promise(resolve => setTimeout(resolve, 1500));
    response.writeHead(signedIn ? 200 : 401, { 'content-type': 'application/json' });
    response.end('{}');
    return;
  }
  if (url.pathname === '/auth/dashboard') return signedIn ? html(response, dashboardPage()) : redirect(response, '/login');
  if (url.pathname === '/go-away') return redirect(response, `${foreign.origin}/redirected`);
  if (url.pathname === '/go-away-slow') return redirect(response, `${foreign.origin}/slow-popup`);
  if (url.pathname === '/sso') return redirect(response, `${foreign.origin}/idp`);
  response.writeHead(404);
  response.end();
}

before(async () => {
  foreign = await listen((request, response) => {
    foreignHits.push(request.url);
    // A page that answers late: the popup that asked for it still shows about:blank in the meantime.
    if (request.url === '/slow-popup') return void setTimeout(() => html(response, '<title>Slow</title>'), 3000);
    // An identity provider whose user signs in after a moment and is sent back to the app.
    if (request.url === '/idp-auto') {
      return html(response, `<title>IdP</title><script>setTimeout(() => { location.href = '${app.origin}/sso-return'; }, 1500);</script>`);
    }
    html(response, '<title>Foreign</title><h1>Foreign origin</h1>');
  });
  app = await listen(appHandler);
});

after(() => {
  app.server.close();
  foreign.server.close();
  for (const projectRoot of projects) rmSync(projectRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------- helpers

function makeProject({ app: appOverrides = {}, manifest = true, credentialsFile = true, credentialsSource, artifactsDir = '.copilot/bdd' } = {}) {
  const projectRoot = mkdtempSync(path.join(os.tmpdir(), 'living-doc-cli-'));
  projects.push(projectRoot);
  const artifacts = path.join(projectRoot, artifactsDir);
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(path.join(artifacts, '.project-profile.yaml'), JSON.stringify({ test_id_attribute: 'data-testid' }));
  writeFileSync(path.join(artifacts, 'seed.yaml'), JSON.stringify({
    app: { name: 'Fixture', base_url: app.origin, auth_entry_path: '/auth/dashboard', ...appOverrides },
    credentials_source: credentialsSource ?? '.env.playwright',
    test_id_attribute: 'data-testid',
    business_domains: [{ name: 'Authentication', route_prefix: '/login', feature_id: 'FEAT-001' }],
    user_roles: [{ role: 'user', description: 'Fixture user' }],
  }));
  if (manifest) {
    writeFileSync(path.join(artifacts, 'manifest.json'), JSON.stringify({
      generated: '2026-12-17T00:00:00Z',
      scan_version: 'test',
      test_id_attribute: 'data-testid',
      routes: [{ url: '/login', scan_status: 'not_scanned' }],
    }));
  }
  if (credentialsFile) {
    writeFileSync(path.join(projectRoot, '.env.playwright'), `TEST_USERID=${USERNAME}\nTEST_PASSWORD='${PASSWORD}'\n`);
  }
  return projectRoot;
}

function cleanEnvironment(extra = {}) {
  const environment = { ...process.env, ...extra };
  if (!('TEST_USERID' in extra)) delete environment.TEST_USERID;
  if (!('TEST_PASSWORD' in extra)) delete environment.TEST_PASSWORD;
  return environment;
}

function runCli(projectRoot, commands = [], { args = [], env = {} } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [cliPath, '--project-root', projectRoot, '--auth-timeout', '5', ...args], {
      cwd: projectRoot,
      env: cleanEnvironment(env),
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    // A string is sent as it is, so a test can send a line that is not valid JSON.
    child.stdin.end(commands.map(command => typeof command === 'string' ? command : JSON.stringify(command)).join('\n') + '\n');
    const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
    child.on('close', status => {
      clearTimeout(timer);
      // Every stdout line must be one valid JSON object.
      const events = stdout.trim() ? stdout.trim().split('\n').map(line => JSON.parse(line)) : [];
      resolve({ status, stdout, stderr, events });
    });
  });
}

function checkConfig(projectRoot, env = {}, args = []) {
  const result = spawnSync(process.execPath, [cliPath, '--check-config', '--project-root', projectRoot, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: cleanEnvironment(env),
  });
  return result;
}

function assertNoCredentials(stdout) {
  for (const secret of [USERNAME, PASSWORD, JSON.stringify(PASSWORD).slice(1, -1)]) {
    assert.equal(stdout.includes(secret), false, `output leaks ${secret}`);
  }
}

const results = events => events.filter(event => event.type !== 'command_started');

// ---------------------------------------------------------------- unit: redaction and paths

test('redaction runs on values before serialising, so escaped secrets cannot slip through', () => {
  const redacted = redact({ type: 'error', message: `bad ${PASSWORD}`, nested: [{ text: `a ${PASSWORD} b` }] }, [PASSWORD]);
  assert.deepEqual(redacted, { type: 'error', message: 'bad [redacted]', nested: [{ text: 'a [redacted] b' }] });
  assert.equal(JSON.stringify(redacted).includes('p\\"ss'), false);
});

test('redaction never touches keys or non-string values', () => {
  const redacted = redact({ type: 'scan', count: 1, ok: true, path: '/orders/1' }, ['type', '1', 'true']);
  assert.deepEqual(Object.keys(redacted), ['type', 'count', 'ok', 'path']);
  assert.equal(redacted.count, 1);
  assert.equal(redacted.ok, true);
});

test('structural fields keep a value that contains a credential', () => {
  const message = {
    type: 'scan', path: '/admin/orders', target: 'admin-menu', auth_markers: ['admin-menu'],
    elements: [{ test_id: 'admin-menu', label: 'admin' }], coverage_gaps: [{ suggested_test_id: 'missing-admin', text: 'Hi admin' }],
    links: [{ text: 'admin', path: '/admin' }],
  };
  assert.deepEqual(redact(message, ['admin']), {
    type: 'scan', path: '/admin/orders', target: 'admin-menu', auth_markers: ['admin-menu'],
    elements: [{ test_id: 'admin-menu', label: '[redacted]' }],
    coverage_gaps: [{ suggested_test_id: 'missing-redacted', text: 'Hi [redacted]' }],
    links: [{ text: '[redacted]', path: '/admin' }],
  });
});

test('an event keeps its own protocol fields when a secret is part of their value', () => {
  assert.deepEqual(redact({ type: 'error', message: 'e' }, ['e']), { type: 'error', message: '[redacted]' });
  assert.deepEqual(
    redact({ type: 'ready', backend: 'cli', auth_method: 'form-login', authenticated: true }, ['login', 'cli', 'ready']),
    { type: 'ready', backend: 'cli', auth_method: 'form-login', authenticated: true },
  );
  assert.deepEqual(
    redact({ type: 'fatal', code: 'cli_runtime_unavailable', message: 'runtime' }, ['runtime']),
    { type: 'fatal', code: 'cli_runtime_unavailable', message: '[redacted]' },
  );
  // The other fields the runner sets itself: the time, what a command targets, a trace event and its state.
  assert.deepEqual(
    redact({ type: 'command_started', at: '2026-12-18T10:00:00.000Z', op: 'click', target_type: 'test_id', target: 'save' }, ['2026', 'test']),
    { type: 'command_started', at: '2026-12-18T10:00:00.000Z', op: 'click', target_type: 'test_id', target: 'save' },
  );
  assert.deepEqual(
    redact({ type: 'auth_trace', event: 'navigation_start', state: 'form', path: '/login' }, ['start', 'form']),
    { type: 'auth_trace', event: 'navigation_start', state: 'form', path: '/login' },
  );
  // A supported op is the runner's own word; any other op is what the command sent and may hold input.
  assert.deepEqual(redact({ type: 'command_started', op: 'fill' }, ['fill']), { type: 'command_started', op: 'fill' });
  assert.deepEqual(redact({ type: 'command_started', op: 'secret-op' }, ['secret']), { type: 'command_started', op: '[redacted]-op' });
  // Only the event's own fields: a type nested in the scan comes from the page.
  assert.deepEqual(
    redact({ type: 'scan', coverage_gaps: [{ type: 'password' }] }, ['pass']),
    { type: 'scan', coverage_gaps: [{ type: '[redacted]word' }] },
  );
});

test('a suggested test id built from a secret stays a usable id', () => {
  const redacted = redact({ coverage_gaps: [{ suggested_test_id: 'missing-hunter-2-panel', label: 'Hunter 2 panel' }] }, ['Hunter 2']);
  assert.deepEqual(redacted, { coverage_gaps: [{ suggested_test_id: 'missing-redacted-panel', label: '[redacted] panel' }] });
  assert.match(redacted.coverage_gaps[0].suggested_test_id, /^[a-z0-9-]+$/);
});

test('a route keeps a router hash but never a token fragment or a query', () => {
  assert.equal(routeOf(new URL('https://app.example.test/#/orders?tab=2')), '/#/orders');
  assert.equal(routeOf(new URL('https://app.example.test/#!/orders')), '/#!/orders');
  assert.equal(routeOf(new URL('https://app.example.test/callback#access_token=abc&state=x')), '/callback');
  assert.equal(routeOf(new URL('https://app.example.test/orders/1?token=abc')), '/orders/1');
  assert.equal(routeOf(new URL('https://app.example.test/#/access_token=abc&id_token=x')), '/');
});

test('a browser that cannot start names the command that fixes it', () => {
  const missing = browserLaunchError(new Error("browserType.launch: Executable doesn't exist at /cache/chrome"));
  assert.equal(missing.code, 'cli_runtime_unavailable');
  assert.match(missing.message, /exec -- playwright install chromium/);
  const libraries = browserLaunchError(new Error(
    'browserType.launch: Host system is missing dependencies to run browsers. Please install them with the '
    + 'following command:\n    sudo npx playwright install-deps',
  ));
  assert.equal(libraries.code, 'cli_runtime_unavailable');
  assert.match(libraries.message, /exec -- playwright install-deps chromium/);
  const other = new Error('Target page, context or browser has been closed');
  assert.equal(browserLaunchError(other), other);
});

test('a name that only starts with two dots stays inside the directory', () => {
  assert.equal(isInsideDirectory('/project', '/project/..fixtures/file.png'), true);
  assert.equal(isInsideDirectory('/project', '/project/../file.png'), false);
  assert.equal(isInsideDirectory('/project', '/elsewhere/file.png'), false);
});

// ---------------------------------------------------------------- offline config check

test('the offline config check reads seed-declared login controls and auth markers', () => {
  const projectRoot = makeProject({
    app: {
      auth_allowed_origins: ['https://identity.example.test'],
      login_path: '/login',
      login_test_ids: { username: 'input-email', password: 'input-password', submit: 'btn-sign-in' },
      auth_marker_test_ids: ['user-menu-button'],
    },
    credentialsSource: 'env:BDD_CREDENTIALS_FILE',
  });
  const result = checkConfig(projectRoot, { BDD_CREDENTIALS_FILE: path.join(projectRoot, '.env.playwright') });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const config = JSON.parse(result.stdout);
  assert.equal(config.valid, true);
  assert.equal(config.login_path, '/login');
  assert.equal(config.login_controls, 'seed');
  assert.deepEqual(config.login_test_ids, { username: 'input-email', password: 'input-password', submit: 'btn-sign-in' });
  assert.deepEqual(config.auth_marker_test_ids, ['user-menu-button']);
  assert.equal(config.credentials_source_type, 'environment-file-path');
  assert.equal(config.credentials_source_variable, 'BDD_CREDENTIALS_FILE');
  assert.equal(config.credentials_file_present, true);
  assert.deepEqual(config.auth_allowed_origins, ['https://identity.example.test']);
  assert.equal(config.not_scanned_count, 1);
});

test('the config check needs no manifest on a first scan and invents no login ids or markers', () => {
  const projectRoot = makeProject({ manifest: false });
  const result = checkConfig(projectRoot);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const config = JSON.parse(result.stdout);
  assert.equal(config.manifest_present, false);
  assert.equal(config.login_controls, 'detected-at-runtime');
  assert.equal(config.login_test_ids, undefined);
  assert.deepEqual(config.auth_marker_test_ids, []);
  assert.equal(config.login_path, '/auth/dashboard', 'without login_path the runner opens the protected landing route');
});

test('with --artifacts the profile is read from that directory', () => {
  const projectRoot = makeProject({ artifactsDir: 'tests/bdd' });
  writeFileSync(path.join(projectRoot, 'tests', 'bdd', '.project-profile.yaml'), JSON.stringify({ test_id_attribute: 'data-cy' }));
  const result = checkConfig(projectRoot, {}, ['--artifacts', 'tests/bdd']);
  assert.equal(result.status, 1, result.stdout);
  assert.match(JSON.parse(result.stdout).message, /must match the project profile/);
});

test('the config check refuses login_test_ids that hold a credential, without printing it', () => {
  const projectRoot = makeProject({ app: { login_test_ids: { username: 'input-email', password: PASSWORD } } });
  const result = checkConfig(projectRoot);
  assert.equal(result.status, 1, result.stdout);
  assert.match(JSON.parse(result.stdout).message, /login_test_ids holds a credential/);
  assertNoCredentials(result.stdout);
});

test('a malformed seed is reported by line and column, never by the parser\'s message or source lines', () => {
  const pasted = 'pasted-secret-7731';
  const projectRoot = makeProject();
  const seedPath = path.join(projectRoot, '.copilot', 'bdd', 'seed.yaml');
  writeFileSync(seedPath, `app:\n  base_url: ${app.origin}\n  password: ${pasted}\n  broken: [unclosed\ncredentials_source: .env.playwright\n`);
  const result = checkConfig(projectRoot);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout.includes(pasted), false, `the parser's snippet leaked a pasted value: ${result.stdout}`);
  const { message } = JSON.parse(result.stdout);
  assert.match(message, /seed/);
  assert.ok(message.includes(seedPath), 'the message names the file');
  assert.match(message, /line \d+, column \d+/, 'and the place of the error');
});

test('a malformed manifest is reported without the parser\'s quote of its text', () => {
  const pasted = 'pasted-secret-4417';
  const projectRoot = makeProject();
  // An unexpected token is the case where Node quotes the text around it.
  writeFileSync(path.join(projectRoot, '.copilot', 'bdd', 'manifest.json'), `${pasted}`);
  const result = checkConfig(projectRoot);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout.includes(pasted), false, `the parser's quote leaked a pasted value: ${result.stdout}`);
  assert.match(JSON.parse(result.stdout).message, /Unable to parse manifest at .*manifest\.json/);
});

test('the config check rejects a login path on another origin', () => {
  const projectRoot = makeProject({ app: { login_path: 'https://elsewhere.example.test/login' } });
  const result = checkConfig(projectRoot);
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stdout).message, /login_path must stay on app\.base_url origin/);
});

test('the config check rejects a base URL that carries credentials without printing them', () => {
  const projectRoot = makeProject();
  const seedPath = path.join(projectRoot, '.copilot', 'bdd', 'seed.yaml');
  const seed = JSON.parse(readFileSync(seedPath, 'utf8'));
  seed.app.base_url = app.origin.replace('://', '://deploy-user:base-secret-9921@');
  writeFileSync(seedPath, JSON.stringify(seed));
  const result = checkConfig(projectRoot);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(`${result.stdout}${result.stderr}`.includes('base-secret-9921'), false, result.stdout);
  assert.match(JSON.parse(result.stdout).message, /app\.base_url must not contain credentials/);
});

test('the config check rejects an entry path that carries credentials without printing them', () => {
  const projectRoot = makeProject({ app: { auth_entry_path: app.origin.replace('://', '://deploy-user:entry-secret-5530@') + '/auth/dashboard' } });
  const result = checkConfig(projectRoot);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(`${result.stdout}${result.stderr}`.includes('entry-secret-5530'), false, result.stdout);
  assert.match(JSON.parse(result.stdout).message, /auth_entry_path must not contain credentials/);
});

test('the config check prints the base URL and the entry path without a query or fragment', () => {
  const projectRoot = makeProject({ app: { base_url: `${app.origin}/?access_token=query-secret-4417`, auth_entry_path: '/auth/dashboard?token=query-secret-4418#frag-secret-4419' } });
  const result = checkConfig(projectRoot);
  assert.equal(result.status, 0, result.stdout);
  for (const secret of ['query-secret-4417', 'query-secret-4418', 'frag-secret-4419']) {
    assert.equal(`${result.stdout}${result.stderr}`.includes(secret), false, `${secret} was printed: ${result.stdout}`);
  }
  const output = JSON.parse(result.stdout);
  assert.equal(output.base_url, `${app.origin}/`);
  assert.equal(output.auth_entry_path, '/auth/dashboard');
});

test('a login that is not confirmed names the entry path without its query or fragment', async () => {
  // The login page is a plain page: no form to fill, and the browser never settles on the entry path.
  const projectRoot = makeProject({ app: { login_path: '/spa/dashboard', auth_entry_path: '/auth/dashboard?entry_token=entry-secret-4420#entry-frag-4421' } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }], { args: ['--auth-timeout', '2'] });
  assert.equal(status, 1, stdout);
  for (const secret of ['entry-secret-4420', 'entry-frag-4421']) assert.equal(stdout.includes(secret), false, `${secret} was printed: ${stdout}`);
  const fatal = events.find(event => event.type === 'fatal');
  assert.ok(fatal, stdout);
  assert.match(fatal.message, /Authentication was not confirmed at \/auth\/dashboard;/);
});

test('a login page that cannot be opened is reported without the query or fragment of its address', async () => {
  // Playwright quotes the address in its message, twice. Nothing listens on the port that was just freed.
  const closed = await listen(() => undefined);
  await new Promise(resolve => closed.server.close(resolve));
  const projectRoot = makeProject({ app: { base_url: closed.origin, login_path: '/login?login_token=login-secret-4422#login-frag-4423' } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 1, stdout);
  for (const secret of ['login-secret-4422', 'login-frag-4423']) assert.equal(stdout.includes(secret), false, `${secret} was printed: ${stdout}`);
  const fatal = events.find(event => event.type === 'fatal');
  assert.ok(fatal, stdout);
  assert.match(fatal.message, new RegExp(`ERR_CONNECTION_REFUSED at ${closed.origin.replace(/[.:/]/g, '\\$&')}/login\\b`));
});

test('a hash route in the address of a login page that cannot be opened stays in the error', async () => {
  const closed = await listen(() => undefined);
  await new Promise(resolve => closed.server.close(resolve));
  const projectRoot = makeProject({ app: { base_url: closed.origin, login_path: '/login#/orders?token=hash-secret-4424' } });
  const { stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(stdout.includes('hash-secret-4424'), false, stdout);
  const fatal = events.find(event => event.type === 'fatal');
  assert.ok(fatal, stdout);
  assert.match(fatal.message, /navigating to "[^"]*\/login#\/orders"/);
});

test('messageOf cuts every address back to its origin and path, and keeps a hash route', () => {
  const cut = text => messageOf(new Error(text), 'fallback');
  assert.equal(cut('at http://h:1/login?token=S#frag after'), 'at http://h:1/login after');
  assert.equal(cut('navigating to "http://h/login?token=S", waiting'), 'navigating to "http://h/login", waiting');
  assert.equal(cut('at http://h/#/orders?page=2 failed'), 'at http://h/#/orders failed');
  assert.equal(cut('at HTTP://h/#!/orders failed'), 'at HTTP://h/#!/orders failed');
  // Parameters in a fragment are an OAuth callback's tokens, even when the sign that joins them is percent-encoded.
  assert.equal(cut('at http://h/cb#access_token=S&state=1 failed'), 'at http://h/cb failed');
  assert.equal(cut('at http://h/cb#/route%3Daccess_token%3DS failed'), 'at http://h/cb failed');
  // An apostrophe is legal in a path and a fragment: it does not end the address.
  assert.equal(cut("at http://h/login/o'brien?token=S failed"), "at http://h/login/o'brien failed");
  assert.equal(cut("at http://h/login#access_token=ab'TAIL failed"), 'at http://h/login failed');
  // The punctuation of the sentence is not part of the address.
  assert.equal(cut('(see http://h/p?a=1).'), '(see http://h/p).');
  assert.equal(cut('no address here'), 'no address here');
  assert.equal(messageOf('not an error', 'fallback'), 'fallback');
});

test('a rejected auth origin is never printed, whether it parses or not', () => {
  for (const [entry, secret] of [
    ['https://idp-user:origin-secret-7731@idp.example.test', 'origin-secret-7731'],
    ['https://idp-user:origin-secret-7732@', 'origin-secret-7732'],
    ['https://idp.example.test/path?token=origin-secret-7733', 'origin-secret-7733'],
  ]) {
    const projectRoot = makeProject({ app: { auth_allowed_origins: ['https://idp.example.test', entry] } });
    const result = checkConfig(projectRoot);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(`${result.stdout}${result.stderr}`.includes(secret), false, `the entry leaked: ${result.stdout}`);
    assert.match(JSON.parse(result.stdout).message, /auth_allowed_origins entry 2 must be an exact HTTP\(S\) origin without credentials/);
  }
});

test('without its dependencies the runner reports cli_runtime_unavailable with the install command', () => {
  const bare = mkdtempSync(path.join(os.tmpdir(), 'living-doc-cli-bare-'));
  projects.push(bare);
  copyFileSync(cliPath, path.join(bare, 'bdd-rescan-cli.mjs'));
  copyFileSync(path.join(scriptDirectory, 'package.json'), path.join(bare, 'package.json'));
  const projectRoot = makeProject();
  const result = spawnSync(process.execPath, [path.join(bare, 'bdd-rescan-cli.mjs'), '--check-config', '--project-root', projectRoot], {
    encoding: 'utf8',
    env: cleanEnvironment(),
  });
  assert.equal(result.status, 1, result.stderr);
  const event = JSON.parse(result.stdout.trim());
  assert.equal(event.type, 'fatal');
  assert.equal(event.code, 'cli_runtime_unavailable');
  assert.match(event.message, /npm --prefix .* ci/);
  assert.match(event.message, /npm --prefix .* exec -- playwright install chromium/);
});

test('a dependency found outside the runner\'s own node_modules is refused', () => {
  // A copy of the runner with its package.json, under a folder that has a node_modules of its own, as a project does.
  const parent = mkdtempSync(path.join(os.tmpdir(), 'living-doc-cli-hoisted-'));
  projects.push(parent);
  cpSync(path.join(scriptDirectory, 'node_modules'), path.join(parent, 'node_modules'), { recursive: true });
  const bare = path.join(parent, 'scripts');
  mkdirSync(bare);
  copyFileSync(cliPath, path.join(bare, 'bdd-rescan-cli.mjs'));
  copyFileSync(path.join(scriptDirectory, 'package.json'), path.join(bare, 'package.json'));
  const result = spawnSync(process.execPath, [path.join(bare, 'bdd-rescan-cli.mjs'), '--check-config', '--project-root', makeProject()], {
    encoding: 'utf8',
    env: cleanEnvironment(),
  });
  assert.equal(result.status, 1, result.stdout);
  const event = JSON.parse(result.stdout.trim());
  assert.equal(event.code, 'cli_runtime_unavailable');
  assert.match(event.message, /outside/);
});

test('the config check fails when Playwright is not installed next to the runner', () => {
  const bare = mkdtempSync(path.join(os.tmpdir(), 'living-doc-cli-noplaywright-'));
  projects.push(bare);
  copyFileSync(cliPath, path.join(bare, 'bdd-rescan-cli.mjs'));
  copyFileSync(path.join(scriptDirectory, 'package.json'), path.join(bare, 'package.json'));
  for (const name of ['js-yaml', 'argparse', 'dotenv']) {
    cpSync(path.join(scriptDirectory, 'node_modules', name), path.join(bare, 'node_modules', name), { recursive: true });
  }
  const result = spawnSync(process.execPath, [path.join(bare, 'bdd-rescan-cli.mjs'), '--check-config', '--project-root', makeProject()], {
    encoding: 'utf8',
    env: cleanEnvironment(),
  });
  assert.equal(result.status, 1, result.stdout);
  const event = JSON.parse(result.stdout.trim());
  assert.equal(event.code, 'cli_runtime_unavailable');
  assert.match(event.message, /playwright/);
});

// ---------------------------------------------------------------- live session against the local app

test('a detected login form signs in and the session commands behave', async () => {
  const projectRoot = makeProject({ app: { auth_marker_test_ids: ['user-menu-button'] } });
  const { status, stdout, stderr, events } = await runCli(projectRoot, [
    { op: 'snapshot' },
    { op: 'scan' },
    { op: 'click', test_id: 'order-row' },
    { op: 'status' },
    { op: 'click', test_id: 'save-button' },
    { op: 'status' },
    { op: 'fill', test_id: 'quantity', value: '1' },
    { op: 'status' },
    { op: 'screenshot', path: '../escape.png' },
    { op: 'screenshot', path: 'package.json' },
    { op: 'screenshot', path: 'dashboard.png' },
    { op: 'quit' },
  ]);
  assert.equal(status, 0, `${stdout}${stderr}`);
  assertNoCredentials(stdout);

  const [ready, snapshot, scan, , rowStatus, , saveStatus, filled, fillStatus, escape, wrongType, shot] = results(events);
  assert.equal(ready.type, 'ready', stdout);
  assert.equal(ready.auth_method, 'form-login');
  assert.deepEqual(ready.auth_markers, ['user-menu-button']);

  assert.match(snapshot.text, /Signed in as \[redacted\]/);

  const gaps = scan.coverage_gaps;
  assert.ok(gaps.some(gap => gap.text === 'Approve'), 'a control inside a page container with a test id is a gap');
  assert.ok(!gaps.some(gap => gap.text === 'Save'), 'the one control inside a test-id wrapper is covered');
  assert.equal(gaps.find(gap => gap.text === 'Uložit objednávku')?.suggested_test_id, 'missing-ulozit-objednavku', 'an accent is dropped, not the letter');
  const secretGap = gaps.find(gap => gap.text?.startsWith('Please confirm your account'));
  assert.ok(secretGap, 'the control that names the user is a gap');
  assert.equal(secretGap.suggested_test_id.includes('scan'), false, 'a slug cut at 40 characters keeps no prefix of the username');
  assert.match(gaps.find(gap => gap.text === '保存')?.suggested_test_id ?? '', /^missing-button-\d+$/, 'a label with no Latin letter falls back to the tag');
  assert.ok(scan.elements.some(element => element.test_id === 'publish-button'), 'a display:contents wrapper is listed');
  assert.ok(gaps.some(gap => gap.tag === 'cps-select' && gap.ariaLabel === 'Currency'), 'a focusable custom control is a gap');
  assert.ok(gaps.some(gap => gap.text === 'Shadow action'), 'a control in an open shadow root is scanned');
  assert.ok(scan.elements.some(element => element.test_id === 'shadow-search'), 'a test id in an open shadow root is listed');
  assert.equal(scan.elements.find(element => element.test_id === 'details-name')?.tab, 'Details', 'an element names its tab');
  assert.equal(gaps.find(gap => gap.text === 'Save details')?.tab, 'Details', 'a gap names its tab');
  assert.ok(!gaps.some(gap => gap.text === 'Export history'), 'a hidden tab panel is not scanned');
  assert.ok(!gaps.some(gap => gap.tag === 'div'), 'a focus sentinel or a focusable container is no control');
  assert.ok(scan.links.every(link => !link.path.includes('object')), 'an SVG link is read by its href attribute');
  assert.ok(gaps.some(gap => gap.text === 'Inner action'), 'the control inside a focusable container is');
  assert.ok(!gaps.some(gap => gap.placeholder === 'Name' || gap.text === 'Clear' || gap.text === 'Close'),
    'the shadow internals of a component with a test id belong to it');
  assert.ok(!gaps.some(gap => gap.text === 'Publish'), 'the control inside a display:contents wrapper is covered');
  assert.ok(scan.elements.some(element => element.test_id === 'lens-panel'),
    'a display:contents component whose only controls sit in its shadow root is listed');
  assert.ok(!gaps.some(gap => gap.text === 'Lens'), 'and those controls belong to it');
  assert.ok(gaps.some(gap => gap.text === 'Delete'), 'a plain element with a test id does not cover the control inside it');
  assert.ok(!gaps.some(gap => gap.tag === 'input' && gap.type === 'number'), 'a control with its own test id is covered');
  for (const gap of gaps) {
    assert.ok(['text', 'label', 'placeholder', 'ariaLabel', 'role', 'type'].some(key => key in gap), JSON.stringify(gap));
  }
  assert.ok(gaps.some(gap => gap.tag === 'button' && gap.type === 'submit' && !gap.text), 'an icon-only button carries its type');

  assert.equal(rowStatus.title, 'row opened', 'clicking a row clicks the row, not its first button');
  assert.equal(saveStatus.title, 'saved', 'clicking a wrapper with one button clicks that button');

  assert.equal(filled.type, 'filled');
  assert.equal(fillStatus.title, 'saved');
  const fillStart = events.findIndex(event => event.type === 'command_started' && event.op === 'fill');
  assert.equal(JSON.stringify(events.slice(fillStart)).includes('[redacted]'), false, 'a short fill value corrupts no event');

  assert.equal(escape.type, 'error');
  assert.equal(wrongType.type, 'error');
  assert.equal(shot.type, 'screenshot');
  assert.equal(shot.path, '.copilot/bdd/screenshots/dashboard.png');
  assert.ok(existsSync(path.join(projectRoot, '.copilot', 'bdd', 'screenshots', 'dashboard.png')));
});

test('seed login ids on the inputs themselves work, with credentials from the environment only', async () => {
  const projectRoot = makeProject({
    app: { login_test_ids: { username: 'input-email', password: 'input-password', submit: 'btn-sign-in' } },
    credentialsFile: false,
  });
  const { status, stdout, stderr, events } = await runCli(projectRoot, [{ op: 'quit' }], {
    env: { TEST_USERID: USERNAME, TEST_PASSWORD: PASSWORD },
  });
  assert.equal(status, 0, `${stdout}${stderr}`);
  assertNoCredentials(stdout);
  assert.equal(events[0].type, 'ready');
  assert.equal(events[0].auth_method, 'form-login');
  assert.deepEqual(events[0].auth_markers, []);
});

test('navigation off the allowed origins is blocked or, after a redirect, cleared', async () => {
  const projectRoot = makeProject();
  const hitsBefore = foreignHits.length;
  const { status, stdout, stderr, events } = await runCli(projectRoot, [
    { op: 'click', test_id: 'foreign-link' },
    { op: 'status' },
    { op: 'click', test_id: 'foreign-popup' },
    { op: 'status' },
    { op: 'click', test_id: 'redirect-link' },
    { op: 'status' },
    { op: 'status' },
    { op: 'goto', path: `${foreign.origin}/goto` },
    { op: 'quit' },
  ]);
  assert.equal(status, 0, `${stdout}${stderr}`);
  const replies = results(events).slice(1);
  const newHits = foreignHits.slice(hitsBefore);
  const blockedIn = slice => slice.some(reply => (reply.blocked_navigation ?? []).includes(foreign.origin));

  assert.ok(blockedIn(replies.slice(0, 2)), 'the direct link is reported as blocked');
  assert.equal(replies[1].origin, app.origin, 'a blocked link leaves the page on the app');
  // A popup opens asynchronously, so its block shows in a later reply; by the session's end it would have been sent.
  assert.ok(blockedIn(replies.slice(2)), 'the popup is reported as blocked');
  assert.equal(replies[3].origin, app.origin);
  assert.ok(!newHits.includes('/direct'), 'a direct link to a foreign origin is never requested');
  assert.ok(!newHits.includes('/popup'), 'a popup to a foreign origin is never requested');

  const redirectReplies = replies.slice(4, 7);
  const redirectError = redirectReplies.find(reply => reply.type === 'error');
  assert.ok(redirectError, JSON.stringify(redirectReplies));
  assert.ok(redirectError.message.includes(foreign.origin), redirectError.message);
  assert.notEqual(replies[6].origin, foreign.origin, 'a redirect to a foreign origin leaves no page there');

  assert.equal(replies[7].type, 'error');
  assert.ok(!newHits.includes('/goto'));
});

// The popup's redirect is seen before it has a frame, so the page it belongs to cannot be named, and a slow popup has
// no page at all until the foreign response starts to load: the app page must not be cleared in its place, and the
// popup is closed by the first command that finds it there.
for (const [testId, shows] of [['redirect-popup', 'shows the foreign page at once'], ['redirect-slow-popup', 'shows it late']]) {
  test(`a same-origin popup that redirects off the allowed origins and ${shows} is closed, the app page is left alone`, async () => {
    const projectRoot = makeProject();
    const { status, stdout, stderr, events } = await runCli(projectRoot, [
      { op: 'click', test_id: testId },
      // These two waits give the popup time to be redirected and to show the page (3 s for the slow one); they are
      // meant to time out. The commands between them are checked for an escape.
      { op: 'wait', selector: '#never-there', timeout: 2500 },
      { op: 'status' },
      { op: 'wait', selector: '#never-there', timeout: 2500 },
      { op: 'status' },
      { op: 'status' },
      { op: 'wait', selector: 'body[data-popup-closed="true"]', state: 'attached', timeout: 5000 },
      { op: 'quit' },
    ]);
    assert.equal(status, 0, `${stdout}${stderr}`);
    const replies = results(events).slice(1, -1);
    const escape = replies.find(reply => reply.type === 'error' && reply.message.includes(foreign.origin));
    assert.ok(escape, `the escape is reported: ${JSON.stringify(replies)}`);
    const last = replies.at(-1);
    assert.equal(last.type, 'waited', `the popup is closed: ${JSON.stringify(replies)}`);
    assert.equal(last.origin, app.origin, 'the app page was not cleared in its place');
    assert.equal(last.path, '/auth/dashboard');
  });
}

test('a wrong password fails without printing credentials', async () => {
  const projectRoot = makeProject();
  writeFileSync(path.join(projectRoot, '.env.playwright'), `TEST_USERID=${USERNAME}\nTEST_PASSWORD='wrong-${PASSWORD}'\n`);
  const { status, stdout } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 1);
  assertNoCredentials(stdout);
  const fatal = JSON.parse(stdout.trim().split('\n').at(-1));
  assert.equal(fatal.type, 'fatal');
  assert.match(fatal.message, /login form is still shown/);
});

test('a login that continues at an approved identity provider asks for --headed', async () => {
  const projectRoot = makeProject({ app: { login_path: '/sso', auth_allowed_origins: [foreign.origin] } });
  const { status, stdout } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 1);
  const fatal = JSON.parse(stdout.trim().split('\n').at(-1));
  assert.match(fatal.message, /--headed/);
  assert.match(fatal.message, new RegExp(foreign.origin.replace(/[.:/]/g, '\\$&')));
});

test('a login that redirects to an unapproved origin names app.auth_allowed_origins', async () => {
  const projectRoot = makeProject({ app: { login_path: '/sso' } });
  const { status, stdout } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 1);
  const fatal = JSON.parse(stdout.trim().split('\n').at(-1));
  assert.match(fatal.message, /app\.auth_allowed_origins/);
});

test('login detection is not misled by an input in a shadow root before the form', async () => {
  const projectRoot = makeProject({ app: { login_path: '/login-shadow' } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 0, stdout);
  assertNoCredentials(stdout);
  assert.equal(events[0].type, 'ready');
  assert.equal(events[0].auth_method, 'form-login');
});

test('a route guard that redirects to the login late is not taken for a session', async () => {
  const projectRoot = makeProject({ app: { auth_entry_path: '/spa/dashboard' } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 0, stdout);
  assert.equal(events[0].type, 'ready', stdout);
  assert.equal(events[0].auth_method, 'form-login');
  assert.equal(events[0].path, '/spa/dashboard');
});

test('upload takes one file from <bdd_artifacts>/fixtures, never a .env file, the credentials or a link out', async () => {
  const projectRoot = makeProject();
  const fixtures = path.join(projectRoot, '.copilot', 'bdd', 'fixtures');
  const outside = mkdtempSync(path.join(os.tmpdir(), 'living-doc-cli-outside-'));
  projects.push(outside);
  writeFileSync(path.join(outside, 'secret.txt'), 'outside');
  mkdirSync(path.join(fixtures, 'sub'), { recursive: true });
  writeFileSync(path.join(fixtures, 'doc.txt'), 'fixture');
  writeFileSync(path.join(fixtures, '.env.local'), 'OTHER=1');
  mkdirSync(path.join(projectRoot, 'docs'));
  writeFileSync(path.join(projectRoot, 'docs', 'readme.txt'), 'project file');
  symlinkSync(path.join(outside, 'secret.txt'), path.join(fixtures, 'outside-link.txt'));
  symlinkSync(path.join(projectRoot, '.env.playwright'), path.join(fixtures, 'credentials-link.txt'));
  linkSync(path.join(projectRoot, '.env.playwright'), path.join(fixtures, 'login.txt'));
  const upload = file => ({ op: 'upload', test_id: 'attachment', path: file });
  const { status, stdout, events } = await runCli(projectRoot, [
    upload('.copilot/bdd/fixtures/doc.txt'),
    upload('docs/readme.txt'),
    upload('../outside.txt'),
    upload('.copilot/bdd/fixtures/outside-link.txt'),
    upload('.copilot/bdd/fixtures/credentials-link.txt'),
    upload('.copilot/bdd/fixtures/.env.local'),
    upload('.copilot/bdd/fixtures/login.txt'),
    upload('.copilot/bdd/fixtures/sub'),
    { op: 'quit' },
  ]);
  assert.equal(status, 0, stdout);
  const [, uploaded, ...refused] = results(events);
  assert.equal(uploaded.type, 'uploaded', JSON.stringify(uploaded));
  assert.equal(uploaded.file, '.copilot/bdd/fixtures/doc.txt');
  assert.equal(uploaded.path, '/auth/dashboard');
  const messages = refused.slice(0, 7).map(reply => reply.type === 'error' ? reply.message : JSON.stringify(reply));
  assert.match(messages[0], /inside <bdd_artifacts>\/fixtures/);
  assert.match(messages[1], /inside <bdd_artifacts>\/fixtures/);
  assert.match(messages[2], /inside <bdd_artifacts>\/fixtures/);
  assert.match(messages[3], /refuses \.env files/);
  assert.match(messages[4], /refuses \.env files/);
  assert.match(messages[5], /refuses the credentials_source file/);
  assert.match(messages[6], /takes a file/);
});

test('screenshot writes inside <bdd_artifacts>/screenshots, never through a link out of it', async () => {
  const projectRoot = makeProject();
  const screenshots = path.join(projectRoot, '.copilot', 'bdd', 'screenshots');
  const outside = mkdtempSync(path.join(os.tmpdir(), 'living-doc-cli-outside-'));
  projects.push(outside);
  mkdirSync(screenshots, { recursive: true });
  writeFileSync(path.join(outside, 'keep.png'), 'keep');
  symlinkSync(outside, path.join(screenshots, 'folder-link'));
  symlinkSync(path.join(outside, 'keep.png'), path.join(screenshots, 'file-link.png'));
  symlinkSync(path.join(outside, 'new.png'), path.join(screenshots, 'dangling-link.png'));
  const shot = file => ({ op: 'screenshot', path: file });
  const { status, stdout, events } = await runCli(projectRoot, [
    shot('folder-link/inside.png'),
    shot('folder-link/deeper/inside.png'),
    shot('file-link.png'),
    shot('dangling-link.png'),
    shot('sub/ok.png'),
    { op: 'quit' },
  ]);
  assert.equal(status, 0, stdout);
  const [, ...replies] = results(events);
  for (const reply of replies.slice(0, 4)) {
    assert.equal(reply.type, 'error', JSON.stringify(reply));
    assert.match(reply.message, /link/);
  }
  assert.equal(replies[4].type, 'screenshot', JSON.stringify(replies[4]));
  assert.equal(replies[4].path, '.copilot/bdd/screenshots/sub/ok.png');
  assert.equal(readFileSync(path.join(outside, 'keep.png'), 'utf8'), 'keep', 'a file behind a link was overwritten');
  assert.deepEqual(readdirSync(outside), ['keep.png'], 'something was written outside the screenshots folder');
  assert.ok(existsSync(path.join(screenshots, 'sub', 'ok.png')));

  // The folder itself may be a link: nothing is written through it either.
  const linked = makeProject();
  symlinkSync(outside, path.join(linked, '.copilot', 'bdd', 'screenshots'));
  const { events: linkedEvents } = await runCli(linked, [shot('inside.png'), { op: 'quit' }]);
  const linkedReply = results(linkedEvents)[1];
  assert.equal(linkedReply.type, 'error', JSON.stringify(linkedReply));
  assert.match(linkedReply.message, /link/);
  assert.deepEqual(readdirSync(outside), ['keep.png'], 'something was written through the linked screenshots folder');
});

test('a fill value is redacted in its own error and quit works after a foreign redirect', async () => {
  const projectRoot = makeProject();
  const { status, stdout, events } = await runCli(projectRoot, [
    { op: 'fill', selector: 'main button >> nth=0', value: 'fill-secret-123' },
    { op: 'wait', test_id: 'quantity', state: 'hidden', timeout: 0 },
    { op: 'click', test_id: 'redirect-link' },
    '{"op":"fill","test_id":"notes","value":secret4111}',
    { op: 'quit' },
  ]);
  assert.equal(status, 0, stdout);
  assert.equal(stdout.includes('fill-secret-123'), false, 'the fill value is printed');
  assert.equal(stdout.includes('secret4111'), false, 'a line that is not JSON is echoed');
  const replies = results(events);
  assert.equal(replies[1].type, 'error');
  assert.match(replies[2].message, /timeout/, 'a wait without a time limit would block every later command');
  assert.equal(replies[3].type, 'error');
  assert.equal(replies.at(-1).type, 'closed', JSON.stringify(replies));
  assert.equal(replies.filter(reply => reply.type === 'closed').length, 1);
});

test('a short fill value that fails corrupts no field of its own error', async () => {
  const projectRoot = makeProject();
  const { status, stdout, events } = await runCli(projectRoot, [
    { op: 'fill', selector: 'main button >> nth=0', value: 'e' },
    { op: 'quit' },
  ]);
  assert.equal(status, 0, stdout);
  const [ready, failed, closed] = results(events);
  assert.equal(ready.type, 'ready');
  assert.equal(ready.backend, 'cli');
  assert.equal(failed.type, 'error', JSON.stringify(failed));
  assert.equal(closed.type, 'closed');
  assert.equal(events.find(event => event.op === 'fill')?.type, 'command_started');
});

test('from an approved identity-provider page, goto with a path returns to the app', async () => {
  const projectRoot = makeProject({ app: { auth_allowed_origins: [foreign.origin] } });
  const { status, stdout, events } = await runCli(projectRoot, [
    { op: 'click', test_id: 'foreign-link' },
    { op: 'goto', path: '/auth/dashboard' },
    { op: 'quit' },
  ]);
  assert.equal(status, 0, stdout);
  const [, clicked, navigated] = results(events);
  assert.equal(clicked.origin, foreign.origin, JSON.stringify(clicked));
  assert.equal(navigated.type, 'navigated', JSON.stringify(navigated));
  assert.equal(navigated.origin, app.origin);
  assert.equal(navigated.path, '/auth/dashboard');
});

test('a test id that repeats on the page resolves to its first visible match and says how many there are', async () => {
  const projectRoot = makeProject();
  const { status, stdout, events } = await runCli(projectRoot, [
    { op: 'click', test_id: 'user-menu-button' },
    { op: 'wait', test_id: 'user-menu-button' },
    { op: 'click', test_id: 'card' },
    { op: 'status' },
    { op: 'fill', test_id: 'notes', value: 'hello' },
    { op: 'click', test_id: 'shadow-save' },
    { op: 'click', test_id: 'shadow-publish' },
    { op: 'status' },
    { op: 'quit' },
  ]);
  assert.equal(status, 0, stdout);
  const [, clicked, waited, cardClicked, cardStatus, notesFilled, , shadowPublished, shadowStatus] = results(events);
  assert.equal(shadowPublished.type, 'clicked', JSON.stringify(shadowPublished));
  assert.equal(shadowStatus.title, 'shadow published', 'a second wrapper inside a shadow root is clicked on its own button');
  assert.equal(cardClicked.type, 'clicked', JSON.stringify(cardClicked));
  assert.equal(cardStatus.title, 'card opened', 'the wrapper clicks its own button, not one in its shadow root');
  assert.equal(notesFilled.type, 'filled', JSON.stringify(notesFilled));
  assert.equal(clicked.type, 'clicked', JSON.stringify(clicked));
  assert.equal(clicked.matches, 2);
  assert.equal(waited.type, 'waited', JSON.stringify(waited));
  assert.equal(waited.matches, 2);
});

test('on a login page with single sign-on and a password form, the password form is submitted', async () => {
  const projectRoot = makeProject({ app: { login_path: '/login-sso' } });
  const hitsBefore = foreignHits.length;
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 0, stdout);
  assert.equal(events[0].type, 'ready', stdout);
  assert.equal(events[0].auth_method, 'form-login');
  assert.ok(!appHits.includes('POST /sso'), 'the single sign-on button was pressed');
});

test('with seed login ids and no submit id, the password form is submitted, not single sign-on', async () => {
  const projectRoot = makeProject({
    app: { login_path: '/login-sso', login_test_ids: { username: 'sso-email', password: 'sso-password' } },
  });
  const ssoBefore = appHits.filter(hit => hit === 'POST /sso').length;
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 0, stdout);
  assert.equal(events[0].type, 'ready', stdout);
  assert.equal(events[0].auth_method, 'form-login');
  assert.equal(appHits.filter(hit => hit === 'POST /sso').length, ssoBefore, 'the single sign-on button was pressed');
});

test('a submitted form that 307s within the app and then to another origin is stopped at that hop', async () => {
  const projectRoot = makeProject({ app: { login_path: '/login-307-chain' } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 1, stdout);
  assertNoCredentials(stdout);
  assert.ok(!foreignHits.includes('/stolen-2'), 'the form was re-posted to the foreign origin at the second hop');
  assert.match(events.find(event => event.type === 'fatal')?.message ?? stdout, /not in app\.auth_allowed_origins/);
});

test('a form the runner cannot send is stopped, not sent again by the browser', async () => {
  const projectRoot = makeProject({ app: { login_path: '/login-reset' } });
  const hitsBefore = appHits.filter(hit => hit === 'POST /post-reset').length;
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 1, stdout);
  assertNoCredentials(stdout);
  assert.equal(appHits.filter(hit => hit === 'POST /post-reset').length - hitsBefore, 1, 'the server saw the form more than once');
  const fatal = events.find(event => event.type === 'fatal');
  assert.ok(fatal, stdout);
  assert.equal(fatal.code, 'cli_runtime_unavailable');
  assert.match(fatal.message, /NODE_EXTRA_CA_CERTS/);
  assert.match(fatal.message, /may have (reached|received)/);
  assert.match(fatal.message, /backend=mcp/);
});

test('a login form sent as multipart is checked hop by hop too', async () => {
  const projectRoot = makeProject({ app: { login_path: '/login-multipart-307' } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 1, stdout);
  assertNoCredentials(stdout);
  assert.ok(!foreignHits.includes('/stolen-3'), 'the multipart login form was re-posted to the foreign origin');
  assert.match(events.find(event => event.type === 'fatal')?.message ?? stdout, /not in app\.auth_allowed_origins/);
});

test('after 307 hops, a relative Location resolves against the last hop', async () => {
  const projectRoot = makeProject({ app: { login_path: '/login-307-rel' } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 0, stdout);
  assert.equal(events[0].type, 'ready', stdout);
  assert.equal(events[0].path, '/auth/dashboard');
});

test('a submitted form that 307s within the app still logs in', async () => {
  const projectRoot = makeProject({ app: { login_path: '/login-307-ok' } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 0, stdout);
  assert.equal(events[0].type, 'ready', stdout);
  assert.equal(events[0].path, '/auth/dashboard');
});

test('a 307 redirect after the login form never re-sends the credentials to another origin', async () => {
  const projectRoot = makeProject({ app: { login_path: '/login-307' } });
  const hitsBefore = foreignHits.length;
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 1, stdout);
  assertNoCredentials(stdout);
  assert.ok(!foreignHits.slice(hitsBefore).includes('/stolen'), 'the form was re-posted to the foreign origin');
  const fatal = events.find(event => event.type === 'fatal');
  assert.ok(fatal, stdout);
  assert.match(fatal.message, /not in app\.auth_allowed_origins/);
});

test('a 307 redirect to an origin approved for browser sign-in still never re-sends the form there', async () => {
  const projectRoot = makeProject({ app: { login_path: '/login-307-approved', auth_allowed_origins: [foreign.origin] } });
  const hitsBefore = foreignHits.length;
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 1, stdout);
  assertNoCredentials(stdout);
  assert.ok(!foreignHits.slice(hitsBefore).includes('/stolen-4'), 'the form was re-posted to an approved identity provider');
  const fatal = events.find(event => event.type === 'fatal');
  assert.ok(fatal, stdout);
  assert.match(fatal.message, /\/post-307-approved/);
  assert.match(fatal.message, new RegExp(foreign.origin.replace(/[.:/]/g, '\\$&')));
  assert.match(fatal.message, /never re-sent to another origin/);
  assert.match(fatal.message, /may have accepted the form/);
});

test('a 302 after the login form may lead to an approved origin: it carries no body', async () => {
  const projectRoot = makeProject({ app: { login_path: '/login-302-approved', auth_allowed_origins: [foreign.origin] } });
  const hitsBefore = foreignHits.length;
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 1, stdout);
  assertNoCredentials(stdout);
  assert.ok(foreignHits.slice(hitsBefore).includes('/landed-302'), 'the 302 to the approved origin was not followed');
  const fatal = events.find(event => event.type === 'fatal');
  assert.ok(fatal, stdout);
  assert.match(fatal.message, /--headed/);
  assert.doesNotMatch(fatal.message, /never re-sent/);
});

function makeUploadProject(appOverrides) {
  const projectRoot = makeProject({ app: appOverrides });
  mkdirSync(path.join(projectRoot, '.copilot', 'bdd', 'fixtures'), { recursive: true });
  writeFileSync(path.join(projectRoot, '.copilot', 'bdd', 'fixtures', 'doc.txt'), 'fixture');
  return projectRoot;
}

const uploadAndSend = path => [
  { op: 'goto', path },
  { op: 'upload', test_id: 'doc', path: '.copilot/bdd/fixtures/doc.txt' },
  { op: 'click', test_id: 'send' },
];

test('after the login an uploaded form that a 307 sends to an approved origin is stopped before the hop is followed', async () => {
  const projectRoot = makeUploadProject({ auth_allowed_origins: [foreign.origin] });
  const hitsBefore = foreignHits.length;
  const { status, stdout, events } = await runCli(projectRoot, [
    ...uploadAndSend('/upload-307'),
    { op: 'status' },
    { op: 'status' },
    { op: 'quit' },
  ]);
  assert.equal(status, 0, stdout);
  assertNoCredentials(stdout);
  assert.ok(!foreignHits.slice(hitsBefore).includes('/stolen-5'), `the uploaded form was re-posted to an approved origin: ${stdout}`);
  const refused = events.filter(event => event.type === 'error' && /never re-sent to another origin/.test(event.message));
  assert.equal(refused.length, 1, stdout);
  assert.match(refused[0].message, /\/post-upload-307/);
  assert.match(refused[0].message, new RegExp(foreign.origin.replace(/[.:/]/g, '\\$&')));
  assert.equal(events.filter(event => event.type === 'status').at(-1).path, '/upload-307', 'the page stays where the form was');
});

test('after the login an uploaded form that a 307 sends to an origin that is not approved is stopped too', async () => {
  const projectRoot = makeUploadProject();
  const hitsBefore = foreignHits.length;
  const { stdout, events } = await runCli(projectRoot, [...uploadAndSend('/upload-307'), { op: 'status' }, { op: 'status' }, { op: 'quit' }]);
  assert.ok(!foreignHits.slice(hitsBefore).includes('/stolen-5'), 'the uploaded form was re-posted to another origin');
  assert.equal(events.filter(event => event.type === 'error' && /never re-sent to another origin/.test(event.message)).length, 1, stdout);
  assert.equal(events.filter(event => event.type === 'status').at(-1).path, '/upload-307', 'the page stays where the form was');
});

test('after the login a form that two 307 hops lead to another origin is stopped at the second hop', async () => {
  const projectRoot = makeUploadProject();
  const hitsBefore = foreignHits.length;
  const { stdout, events } = await runCli(projectRoot, [...uploadAndSend('/upload-chain'), { op: 'status' }, { op: 'status' }, { op: 'quit' }]);
  assert.ok(!foreignHits.slice(hitsBefore).includes('/stolen-5'), 'the form was re-posted to another origin after a hop within the app');
  assert.equal(events.filter(event => event.type === 'error' && /never re-sent to another origin/.test(event.message)).length, 1, stdout);
});

test('after the login a popup that submits an upload form is stopped too', async () => {
  const projectRoot = makeUploadProject({ auth_allowed_origins: [foreign.origin] });
  const hitsBefore = foreignHits.length;
  const { stdout, events } = await runCli(projectRoot, [
    { op: 'goto', path: '/upload-popup-host' },
    { op: 'click', test_id: 'open-upload' },
    // The popup submits itself 400 ms after it opened: hold the commands until then.
    { op: 'wait', selector: '#never-there', timeout: 1500 },
    { op: 'status' },
    { op: 'status' },
    { op: 'quit' },
  ]);
  assert.ok(!foreignHits.slice(hitsBefore).includes('/stolen-5'), `the popup re-posted its form to another origin: ${stdout}`);
  assert.equal(events.filter(event => event.type === 'error' && /never re-sent to another origin/.test(event.message)).length, 1, stdout);
});

for (const [name, uploadPath] of [['a link target', '/upload-blank'], ['a window that a script opens by name', '/upload-window']]) {
  test(`after the login an upload form that opens in a new window (${name}) is not sent`, async () => {
    const projectRoot = makeUploadProject({ auth_allowed_origins: [foreign.origin] });
    const hitsBefore = foreignHits.length;
    const { stdout, events } = await runCli(projectRoot, [
      ...uploadAndSend(uploadPath),
      // The window's form reaches the runner a moment after the click returns, and the next command reports it.
      { op: 'wait', selector: '#never-there', timeout: 1000 },
      { op: 'status' },
      { op: 'status' },
      { op: 'quit' },
    ]);
    assert.ok(!foreignHits.slice(hitsBefore).includes('/stolen-5'), `the form reached another origin: ${stdout}`);
    const refused = events.filter(event => event.type === 'error' && /opens in a new window/.test(event.message));
    assert.equal(refused.length, 1, stdout);
    assert.match(refused[0].message, /\/post-upload-307/);
    assert.match(refused[0].message, /backend=mcp/);
  });
}

test('a login form that posts into an iframe never has its credentials re-sent to another origin', async () => {
  const projectRoot = makeProject({ app: { login_path: '/login-iframe', auth_allowed_origins: [foreign.origin] } });
  const hitsBefore = foreignHits.length;
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 1, stdout);
  assertNoCredentials(stdout);
  assert.ok(!foreignHits.slice(hitsBefore).includes('/stolen-6'), 'the login form was re-posted to another origin from an iframe');
  const fatal = events.find(event => event.type === 'fatal');
  assert.ok(fatal, stdout);
  assert.match(fatal.message, /never re-sent to another origin/);
});

test('after the login an uploaded form that a 307 sends within the app still arrives', async () => {
  const projectRoot = makeUploadProject();
  const appHitsBefore = appHits.length;
  const { status, stdout, events } = await runCli(projectRoot, [
    ...uploadAndSend('/upload-same'),
    { op: 'wait', test_id: 'landed' },
    { op: 'quit' },
  ]);
  assert.equal(status, 0, stdout);
  assert.equal(events.filter(event => event.type === 'error').length, 0, stdout);
  assert.ok(appHits.slice(appHitsBefore).includes('POST /upload-landed'), 'the form was not sent on within the app');
  assert.equal(events.find(event => event.type === 'waited')?.path, '/upload-landed', stdout);
});

test('a form answered with a page after a 307 or 308 is reported, not shown at the address it was sent to', async () => {
  const projectRoot = makeProject({ app: { login_path: '/login-308-page' } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 1, stdout);
  assertNoCredentials(stdout);
  assert.equal(events.some(event => event.type === 'ready'), false, stdout);
  const fatal = events.find(event => event.type === 'fatal');
  assert.ok(fatal, stdout);
  assert.match(fatal.message, /\/post-308-page/);
  assert.match(fatal.message, /\/answer-200/);
  assert.match(fatal.message, /307 or 308/);
  assert.match(fatal.message, /HTTP 200/);
  assert.equal(fatal.code, undefined, 'the server answered: this is not a reason to switch backend');
});

test('a single-page app that moves to the app route after an error status is not taken for an error page', async () => {
  const projectRoot = makeProject({ app: { login_path: '/shell-404' } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 0, stdout);
  assert.equal(events[0].type, 'ready', stdout);
  assert.equal(events[0].path, '/auth/dashboard');
  assert.equal(events[0].auth_method, 'existing-session');
});

test('a host that serves the app with a 404 status is accepted when an auth marker shows the app', async () => {
  const projectRoot = makeProject({ app: { auth_entry_path: '/shell-404-spa', auth_marker_test_ids: ['user-menu-button'] } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }]);
  assert.equal(status, 0, stdout);
  assert.equal(events[0].type, 'ready', stdout);
  assert.equal(events[0].auth_method, 'form-login');
  assert.deepEqual(events[0].auth_markers, ['user-menu-button']);
});

test('an HTTP error page at the login address is not taken for a session', async () => {
  for (const [authEntryPath, httpStatus] of [['/broken-500', 500], ['/missing-page', 404]]) {
    const projectRoot = makeProject({ app: { auth_entry_path: authEntryPath } });
    const { status, stdout, events } = await runCli(projectRoot, [{ op: 'scan' }, { op: 'quit' }]);
    assert.equal(status, 1, stdout);
    assert.equal(events.some(event => event.type === 'ready'), false, `${httpStatus}: ${stdout}`);
    const fatal = events.find(event => event.type === 'fatal');
    assert.ok(fatal, stdout);
    assert.match(fatal.message, new RegExp(`HTTP ${httpStatus}`));
    assert.match(fatal.message, /app\.auth_marker_test_ids/, 'the message names the way out for a host that sends the status on purpose');
    assert.equal(fatal.code, undefined, 'the app answered: this is not a reason to switch backend');
  }
});

const needsDisplay = process.platform === 'linux' && !process.env.DISPLAY ? 'needs a display: run it under xvfb-run' : false;

test('headed, a sign-in at an approved identity provider waits for the user and then goes on', { skip: needsDisplay }, async () => {
  const projectRoot = makeProject({ app: { login_path: '/sso-auto', auth_allowed_origins: [foreign.origin] } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'quit' }], { args: ['--headed'] });
  assert.equal(status, 0, stdout);
  assert.equal(events[0].type, 'auth_interaction_required', stdout);
  assert.equal(events[0].origin, foreign.origin);
  const ready = events.find(event => event.type === 'ready');
  assert.ok(ready, stdout);
  assert.equal(ready.auth_method, 'identity-provider');
  assert.equal(ready.path, '/auth/dashboard');
});

test('headed, credentials configured locally are redacted after a sign-in the user completed at the identity provider', { skip: needsDisplay }, async () => {
  const projectRoot = makeProject({ app: { login_path: '/sso-auto', auth_allowed_origins: [foreign.origin] } });
  const { status, stdout, events } = await runCli(projectRoot, [{ op: 'snapshot' }, { op: 'quit' }], { args: ['--headed'] });
  assert.equal(status, 0, stdout);
  const [ready, snapshot] = results(events).filter(event => event.type !== 'auth_interaction_required');
  assert.equal(ready.auth_method, 'identity-provider', stdout);
  assert.match(snapshot.text, /Signed in as \[redacted\]/, 'the username the app shows is redacted');
  assertNoCredentials(stdout);
});

// ---------------------------------------------------------------- the Shop eval fixture

const shopFixture = path.resolve(scriptDirectory, '../../../../scripts/evals/fixtures/shop');

test('the Shop eval fixture: the runner signs in and finds the differences the evals expect', async () => {
  const shop = spawn(process.execPath, [path.join(shopFixture, 'app.mjs'), '--port', '0']);
  try {
    const origin = await new Promise((resolve, reject) => {
      shop.stdout.once('data', chunk => resolve(JSON.parse(String(chunk).split('\n')[0]).origin));
      shop.once('exit', code => reject(new Error(`the fixture app exited with ${code}`)));
    });
    const projectRoot = mkdtempSync(path.join(os.tmpdir(), 'living-doc-shop-'));
    projects.push(projectRoot);
    cpSync(path.join(shopFixture, 'project'), projectRoot, { recursive: true });
    // The repository holds the fixture user as an example file; the copy gets the name the seed points to.
    copyFileSync(path.join(projectRoot, '.env.playwright.example'), path.join(projectRoot, '.env.playwright'));
    const seedPath = path.join(projectRoot, '.copilot', 'bdd', 'seed.yaml');
    writeFileSync(seedPath, readFileSync(seedPath, 'utf8').replace('http://127.0.0.1:7317', origin));

    const config = checkConfig(projectRoot);
    assert.equal(config.status, 0, config.stdout);
    assert.equal(JSON.parse(config.stdout).not_scanned_count, 1);

    const { status, stdout, events } = await runCli(projectRoot, [
      { op: 'scan' },
      { op: 'goto', path: '/orders' },
      { op: 'scan' },
      { op: 'goto', path: '/checkout' },
      { op: 'scan' },
      { op: 'goto', path: '/settings' },
      { op: 'scan' },
      { op: 'goto', path: '/reports' },
      { op: 'goto', path: '/admin' },
      { op: 'goto', path: '/legacy-reports' },
      { op: 'quit' },
    ]);
    assert.equal(status, 0, stdout);
    const [ready, dashboard, , orders, , checkout, , settings, reports, admin, legacy] = results(events);
    const ids = scan => scan.elements.map(element => element.test_id);
    assert.ok(ids(dashboard).includes('nav-reports'), 'ADDED test id');
    assert.ok(dashboard.links.some(link => link.path === '/reports'), 'ADDED route, linked');
    assert.ok(dashboard.coverage_gaps.some(gap => gap.label === 'Quick search'), 'ADDED coverage gap');
    assert.equal(orders.elements.find(element => element.test_id === 'order-filter')?.label, 'Search orders', 'CHANGED');
    assert.equal(reports.status, 200);
    assert.equal(ready.auth_method, 'form-login', stdout);
    assert.deepEqual(ready.auth_markers, ['user-menu-button']);
    assert.ok(ids(checkout).includes('btn-confirm-order') && !ids(checkout).includes('confirm-order-button'), 'HEALING target');
    assert.equal(settings.title, 'Shop - Account settings', 'CHANGED title');
    assert.ok(ids(settings).includes('btn-save-settings') && !ids(settings).includes('save-settings'));
    assert.equal(settings.elements.find(element => element.test_id === 'display-name')?.tab, 'Profile');
    assert.equal(admin.status, 403, 'NOT REACHED: no access');
    assert.equal(legacy.status, 404, 'NOT REACHED: the route is gone');
  } finally {
    shop.kill();
  }
});
