import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { browserLaunchError, isInsideDirectory, redact, routeOf } from './bdd-rescan-cli.mjs';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(scriptDirectory, 'bdd-rescan-cli.mjs');
const USERNAME = 'scan.user@example.test';
const PASSWORD = 'p"ss\\word-42';
const projects = [];

// ---------------------------------------------------------------- local app and foreign origin

let app;
let foreign;
const foreignHits = [];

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

function loginPage(next = '') {
  return `<title>Login</title>
<form method="post" action="/login">
  <input type="hidden" name="next" value="${next}">
  <label>Email <input data-testid="input-email" name="username" type="email"></label>
  <label>Password <input data-testid="input-password" name="password" type="password"></label>
  <button type="button" data-testid="toggle-password">Show</button>
  <button type="submit" data-testid="btn-sign-in">Sign in</button>
</form>`;
}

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

function dashboardPage() {
  return `<title>Dashboard</title>
<header><button data-testid="user-menu-button">Signed in as ${USERNAME}</button>
  <button data-testid="user-menu-button" style="display:none">Menu</button></header>
<main data-testid="orders-page">
  <button onclick="document.title='approved'">Approve</button>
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
</main>`;
}

async function appHandler(request, response) {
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
  if (url.pathname === '/spa/dashboard') return html(response, spaDashboardPage);
  if (url.pathname === '/api/session') {
    await new Promise(resolve => setTimeout(resolve, 1500));
    response.writeHead(signedIn ? 200 : 401, { 'content-type': 'application/json' });
    response.end('{}');
    return;
  }
  if (url.pathname === '/auth/dashboard') return signedIn ? html(response, dashboardPage()) : redirect(response, '/login');
  if (url.pathname === '/go-away') return redirect(response, `${foreign.origin}/redirected`);
  if (url.pathname === '/sso') return redirect(response, `${foreign.origin}/idp`);
  response.writeHead(404);
  response.end();
}

before(async () => {
  foreign = await listen((request, response) => {
    foreignHits.push(request.url);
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
    child.stdin.end(commands.map(command => JSON.stringify(command)).join('\n') + '\n');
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

test('the config check rejects a login path on another origin', () => {
  const projectRoot = makeProject({ app: { login_path: 'https://elsewhere.example.test/login' } });
  const result = checkConfig(projectRoot);
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stdout).message, /login_path must stay on app\.base_url origin/);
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
  assert.ok(scan.elements.some(element => element.test_id === 'publish-button'), 'a display:contents wrapper is listed');
  assert.ok(!gaps.some(gap => gap.text === 'Publish'), 'the control inside a display:contents wrapper is covered');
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

test('upload takes a fixture but no credentials file, no other .env file and no link out of the project', async () => {
  const projectRoot = makeProject();
  const outside = mkdtempSync(path.join(os.tmpdir(), 'living-doc-cli-outside-'));
  projects.push(outside);
  writeFileSync(path.join(outside, 'secret.txt'), 'outside');
  mkdirSync(path.join(projectRoot, 'fixtures'));
  writeFileSync(path.join(projectRoot, 'fixtures', 'doc.txt'), 'fixture');
  writeFileSync(path.join(projectRoot, '.env.local'), 'OTHER=1');
  symlinkSync(path.join(outside, 'secret.txt'), path.join(projectRoot, 'fixtures', 'outside-link.txt'));
  symlinkSync(path.join(projectRoot, '.env.playwright'), path.join(projectRoot, 'fixtures', 'credentials-link.txt'));
  linkSync(path.join(projectRoot, '.env.playwright'), path.join(projectRoot, 'fixtures', 'login.txt'));
  const upload = file => ({ op: 'upload', test_id: 'attachment', path: file });
  const { status, stdout, events } = await runCli(projectRoot, [
    upload('fixtures/doc.txt'),
    upload('../outside.txt'),
    upload('fixtures/outside-link.txt'),
    upload('fixtures/credentials-link.txt'),
    upload('.env.playwright'),
    upload('.env.local'),
    upload('fixtures/login.txt'),
    upload('fixtures'),
    { op: 'quit' },
  ]);
  assert.equal(status, 0, stdout);
  const [, uploaded, ...refused] = results(events);
  assert.equal(uploaded.type, 'uploaded', JSON.stringify(uploaded));
  assert.equal(uploaded.file, 'fixtures/doc.txt');
  assert.equal(uploaded.path, '/auth/dashboard');
  const messages = refused.slice(0, 7).map(reply => reply.type === 'error' ? reply.message : JSON.stringify(reply));
  assert.match(messages[0], /inside the project root/);
  assert.match(messages[1], /inside the project root, links included/);
  assert.match(messages[2], /refuses \.env files/);
  assert.match(messages[3], /refuses \.env files/);
  assert.match(messages[4], /refuses \.env files/);
  assert.match(messages[5], /refuses the credentials_source file/);
  assert.match(messages[6], /takes a file/);
});

test('a fill value is redacted in its own error and quit works after a foreign redirect', async () => {
  const projectRoot = makeProject();
  const { status, stdout, events } = await runCli(projectRoot, [
    { op: 'fill', selector: 'main button >> nth=0', value: 'fill-secret-123' },
    { op: 'wait', test_id: 'quantity', state: 'hidden', timeout: 0 },
    { op: 'click', test_id: 'redirect-link' },
    { op: 'quit' },
  ]);
  assert.equal(status, 0, stdout);
  assert.equal(stdout.includes('fill-secret-123'), false, 'the fill value is printed');
  const replies = results(events);
  assert.equal(replies[1].type, 'error');
  assert.match(replies[2].message, /timeout/, 'a wait without a time limit would block every later command');
  assert.equal(replies[3].type, 'error');
  assert.equal(replies.at(-1).type, 'closed', JSON.stringify(replies));
  assert.equal(replies.filter(reply => reply.type === 'closed').length, 1);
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
