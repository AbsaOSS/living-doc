#!/usr/bin/env node

import { createInterface } from 'node:readline';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(scriptDirectory, 'package.json'));
const RUNTIME_UNAVAILABLE = 'cli_runtime_unavailable';
const defaultAuthTimeout = 45_000;
const defaultInteractiveAuthTimeout = 300_000;
const readyTimeout = 15_000;
const pollInterval = 250;
const authenticatedSettleTime = 1_000;
const editableSelector = 'input, textarea, [contenteditable]:not([contenteditable="false"])';
const clickTag = 'data-living-doc-click';
let clickCount = 0;
const maxFormRedirects = 10;
// Credential values for this session. Fill values are never kept: they are redacted only in their own command's error.
const credentialSecrets = new Set();

// Two commands with no shell operator between them, so they run the same in sh, PowerShell and cmd.
function installCommand() {
  return `npm --prefix "${scriptDirectory}" ci, then npm --prefix "${scriptDirectory}" exec -- playwright install chromium`;
}

function runtimeUnavailable(reason, fix = `Install the runner's dependencies and browser: run ${installCommand()}`) {
  const error = new Error(`${reason} ${fix}`);
  error.code = RUNTIME_UNAVAILABLE;
  return error;
}

// A browser that cannot start because of this host is a runtime problem, named with the command that fixes it.
export function browserLaunchError(error) {
  const message = error?.message ?? '';
  if (/missing dependencies|install-deps/i.test(message)) {
    return runtimeUnavailable(
      "Chromium's system libraries are missing on this host.",
      `Install them (administrator rights needed): run npm --prefix "${scriptDirectory}" exec -- playwright install-deps chromium`,
    );
  }
  if (/Executable doesn't exist|playwright install/i.test(message)) {
    return runtimeUnavailable('Chromium is not installed for this runner.');
  }
  return error;
}

// Only the install next to the runner counts: a copy found in a parent folder, such as the consuming project's own
// node_modules, is unpinned and unlocked, and its browser build may not match the one the runner installs.
function ownDependencyPath(name) {
  let resolved;
  try {
    resolved = require.resolve(name);
  } catch (error) {
    if (error?.code === 'MODULE_NOT_FOUND') throw runtimeUnavailable(`The runner's dependency ${name} is not installed.`);
    throw error;
  }
  const own = path.join(scriptDirectory, 'node_modules');
  if (!existsSync(own) || !isInsideDirectory(realpathSync(own), realpathSync(resolved))) {
    throw runtimeUnavailable(`The runner's dependency ${name} was found outside ${own}, in ${path.dirname(resolved)}.`);
  }
  return resolved;
}

function dependency(name) {
  return require(ownDependencyPath(name));
}

function parseOptions(argv) {
  const options = {
    projectRoot: process.cwd(),
    profilePath: '.copilot/bdd/.project-profile.yaml',
    usernameVar: 'TEST_USERID',
    passwordVar: 'TEST_PASSWORD',
    profileExplicit: false,
  };
  const valueOptions = new Map([
    ['--project-root', 'projectRoot'],
    ['--profile', 'profilePath'],
    ['--artifacts', 'artifactsPath'],
    ['--seed', 'seedPath'],
    ['--manifest', 'manifestPath'],
    ['--username-var', 'usernameVar'],
    ['--password-var', 'passwordVar'],
    ['--auth-timeout', 'authTimeoutSeconds'],
  ]);
  const booleanOptions = new Map([
    ['--headed', 'headed'],
    ['--check-config', 'checkConfig'],
    ['--diagnostic-auth', 'diagnosticAuth'],
    ['--help', 'help'],
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    if (valueOptions.has(option)) {
      const key = valueOptions.get(option);
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${option} requires a value.`);
      options[key] = value;
      index += 1;
      if (key === 'profilePath') options.profileExplicit = true;
    } else if (booleanOptions.has(option)) {
      options[booleanOptions.get(option)] = true;
    } else {
      throw new Error(`Unknown option: ${option}`);
    }
  }
  if (options.authTimeoutSeconds !== undefined) {
    const seconds = Number(options.authTimeoutSeconds);
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('--auth-timeout takes a positive number of seconds.');
    options.authTimeout = seconds * 1000;
  }
  options.projectRoot = path.resolve(options.projectRoot);
  // The profile sits in the artifacts folder, so --artifacts moves the default profile with it.
  if (!options.profileExplicit && options.artifactsPath) {
    options.profilePath = path.join(options.artifactsPath, '.project-profile.yaml');
  }
  return options;
}

function resolveProjectPath(projectRoot, candidate) {
  return path.isAbsolute(candidate) ? candidate : path.resolve(projectRoot, candidate);
}

export function isInsideDirectory(directory, target) {
  const relative = path.relative(path.resolve(directory), path.resolve(target));
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// A link at the screenshots folder, in a subfolder or as the file itself, would send the write out of it. The
// folders above it are the project's own. What does not exist yet cannot be a link, and mkdir creates it.
function assertNoLinkBelow(directory, target) {
  let current = directory;
  for (const part of ['', ...path.relative(directory, target).split(path.sep)]) {
    current = path.join(current, part);
    let stats;
    try {
      stats = lstatSync(current);
    } catch {
      return;
    }
    if (stats.isSymbolicLink()) throw new Error('screenshot path must not go through a link at or inside <bdd_artifacts>/screenshots.');
  }
}

function toPosix(relativePath) {
  return relativePath.split(path.sep).join('/');
}

async function loadYamlFile(loadYaml, filePath, label) {
  let text;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    throw new Error(`Unable to read ${label} at ${filePath}: ${error.message}`);
  }
  try {
    return loadYaml(text) ?? {};
  } catch (error) {
    // The parser's message quotes the lines around the error, and a pasted password may be one of them.
    const { line, column } = error?.mark ?? {};
    const place = Number.isInteger(line) && Number.isInteger(column) ? ` at line ${line + 1}, column ${column + 1}` : '';
    throw new Error(`Unable to parse ${label} at ${filePath}: invalid YAML${place}. The parser's message was not printed.`);
  }
}

function sameOriginUrl(value, baseUrl, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`seed.yaml app.${field} must be a path.`);
  const url = new URL(value, baseUrl);
  if (url.origin !== baseUrl.origin) throw new Error(`${field} must stay on app.base_url origin.`);
  if (url.username || url.password) throw new Error(`seed.yaml app.${field} must not contain credentials.`);
  return url;
}

function validateAuthAllowedOrigins(values) {
  if (!Array.isArray(values)) {
    throw new Error('seed.yaml app.auth_allowed_origins must be an array of origins.');
  }
  return [...new Set(values.map((value, index) => {
    // A rejected entry is named by its position: a mistaken one may hold a password or a token.
    const rejected = new Error(`seed.yaml app.auth_allowed_origins entry ${index + 1} must be an exact HTTP(S) origin without credentials. The value was not printed.`);
    if (typeof value !== 'string') throw rejected;
    let url;
    try {
      url = new URL(value);
    } catch {
      throw rejected;
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== value || url.username || url.password) throw rejected;
    return url.origin;
  }))];
}

function validateLoginTestIds(value) {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('seed.yaml app.login_test_ids must map username, password and optionally submit to test ids.');
  }
  const isTestId = candidate => typeof candidate === 'string' && candidate.trim() !== '';
  for (const key of ['username', 'password']) {
    if (!isTestId(value[key])) throw new Error(`seed.yaml app.login_test_ids.${key} must be a test id.`);
  }
  if (value.submit !== undefined && !isTestId(value.submit)) {
    throw new Error('seed.yaml app.login_test_ids.submit must be a test id when given.');
  }
  return { username: value.username, password: value.password, ...(value.submit ? { submit: value.submit } : {}) };
}

function validateAuthMarkers(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(testId => typeof testId !== 'string' || !testId.trim())) {
    throw new Error('seed.yaml app.auth_marker_test_ids must be a list of test ids.');
  }
  return [...value];
}

async function loadConfig(options) {
  const { load: loadYaml } = dependency('js-yaml');
  const profilePath = resolveProjectPath(options.projectRoot, options.profilePath);
  let profile = {};
  if (existsSync(profilePath)) {
    profile = await loadYamlFile(loadYaml, profilePath, 'project profile');
  } else if (options.profileExplicit) {
    throw new Error(`Project profile not found at ${profilePath}.`);
  }

  const artifactsPath = resolveProjectPath(
    options.projectRoot,
    options.artifactsPath ?? profile.paths?.bdd_artifacts ?? '.copilot/bdd',
  );
  const seedPath = resolveProjectPath(options.projectRoot, options.seedPath ?? path.join(artifactsPath, 'seed.yaml'));
  const manifestPath = resolveProjectPath(options.projectRoot, options.manifestPath ?? path.join(artifactsPath, 'manifest.json'));
  const seed = await loadYamlFile(loadYaml, seedPath, 'seed');
  // A first scan has no manifest yet; the runner needs it only to check that it agrees with the seed.
  let manifest = null;
  if (existsSync(manifestPath)) {
    let manifestText;
    try {
      manifestText = await readFile(manifestPath, 'utf8');
    } catch (error) {
      throw new Error(`Unable to read manifest at ${manifestPath}: ${error.message}`);
    }
    try {
      manifest = JSON.parse(manifestText);
    } catch {
      // The parser's message quotes the text around the error.
      throw new Error(`Unable to parse manifest at ${manifestPath}: invalid JSON. The parser's message was not printed.`);
    }
    if (!Array.isArray(manifest.routes)) throw new Error('manifest.json routes must be an array.');
  } else if (options.manifestPath) {
    throw new Error(`Manifest not found at ${manifestPath}.`);
  }

  if (!seed?.app?.base_url || !seed.app.auth_entry_path) {
    throw new Error('seed.yaml must define app.base_url and app.auth_entry_path.');
  }
  const testIdAttribute = seed.test_id_attribute ?? profile.test_id_attribute;
  if (!testIdAttribute) throw new Error('seed.yaml or the project profile must define test_id_attribute.');
  if (profile.test_id_attribute && testIdAttribute !== profile.test_id_attribute) {
    throw new Error('seed.yaml test_id_attribute must match the project profile.');
  }
  if (manifest && manifest.test_id_attribute !== testIdAttribute) {
    throw new Error('manifest.json test_id_attribute must match seed.yaml and the project profile.');
  }

  const baseUrl = new URL(seed.app.base_url);
  if (!['http:', 'https:'].includes(baseUrl.protocol)) throw new Error('seed.yaml app.base_url must be an HTTP(S) URL.');
  if (baseUrl.username || baseUrl.password) throw new Error('seed.yaml app.base_url must not contain credentials.');
  const authAllowedOrigins = validateAuthAllowedOrigins(seed.app.auth_allowed_origins ?? []);
  const authEntryUrl = sameOriginUrl(seed.app.auth_entry_path, baseUrl, 'auth_entry_path');
  // Without login_path the runner opens the protected landing route and follows the app to its login.
  const loginUrl = sameOriginUrl(seed.app.login_path ?? seed.app.auth_entry_path, baseUrl, 'login_path');
  const loginTestIds = validateLoginTestIds(seed.app.login_test_ids);
  const authMarkerIds = validateAuthMarkers(seed.app.auth_marker_test_ids);

  const credentialsSource = seed.credentials_source;
  if (typeof credentialsSource !== 'string' || !credentialsSource.trim()) {
    throw new Error('seed.yaml must define credentials_source as a local env-file path or env:VAR_NAME reference.');
  }
  const credentialsSourceMatch = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(credentialsSource);
  if (credentialsSource.startsWith('env:') && !credentialsSourceMatch) {
    throw new Error('credentials_source env: references must use a valid environment variable name.');
  }
  const credentialsSourceVariable = credentialsSourceMatch?.[1];
  const credentialsFile = credentialsSourceVariable ? process.env[credentialsSourceVariable] : credentialsSource;

  return {
    options,
    seed,
    manifest,
    artifactsPath,
    baseUrl,
    authEntryUrl,
    loginUrl,
    loginTestIds,
    authMarkerIds,
    testIdAttribute,
    authAllowedOrigins,
    credentialsPath: credentialsFile ? resolveProjectPath(options.projectRoot, credentialsFile) : null,
    credentialsSourceType: credentialsSourceVariable ? 'environment-file-path' : 'env-file-path',
    credentialsSourceVariable,
  };
}

// Fields that name a route or a control keep their value: a username such as "admin" would otherwise rewrite test
// ids and routes ("[redacted]-menu"). Free text, titles, labels and messages are redacted.
const structuralKeys = new Set(['test_id', 'path', 'target', 'auth_markers', 'file', 'origin']);

// The same slug the page scan builds a suggested test id from: no accent, lower case, letters and digits joined by "-".
function slugOf(text) {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// The runner's own words in an event: no page or command input reaches them, and a credential that happens to be a
// part of one ("e" in "error", "login" in "form-login") must not rewrite it. Only an event's own fields count, a
// type inside the scan comes from the page. The op is the command's word: a supported one is the runner's, any
// other is input.
const protocolKeys = ['type', 'code', 'backend', 'auth_method', 'at', 'target_type', 'event', 'state'];
const supportedOps = ['status', 'snapshot', 'scan', 'goto', 'click', 'fill', 'wait', 'upload', 'screenshot', 'quit'];

export function redact(event, secrets) {
  const redacted = redactValue(event, secrets);
  if (!event || typeof event !== 'object' || Array.isArray(event)) return redacted;
  for (const key of protocolKeys) if (key in event) redacted[key] = event[key];
  if (supportedOps.includes(event.op)) redacted.op = event.op;
  return redacted;
}

function redactValue(value, secrets, key = null) {
  if (structuralKeys.has(key)) return value;
  // A suggested test id is made from page text, so a secret's slug is taken out of it. The placeholder is a word, not
  // "[redacted]": the id must stay a usable selector value.
  if (key === 'suggested_test_id' && typeof value === 'string') {
    return secrets.reduce((id, secret) => {
      const slug = slugOf(secret);
      return slug ? id.split(slug).join('redacted') : id;
    }, value);
  }
  if (typeof value === 'string') {
    return secrets.reduce((text, secret) => text.split(secret).join('[redacted]'), value);
  }
  if (Array.isArray(value)) return value.map(item => redactValue(item, secrets, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redactValue(item, secrets, name)]));
  }
  return value;
}

// A route is the path plus a client-side router's hash (#/orders, #!/orders) without its query. Any other
// fragment is dropped: it can carry tokens, as an OAuth implicit-flow callback does.
export function routeOf(url) {
  const hashRoute = /^#!?\/[^?]*/.exec(url.hash)?.[0] ?? '';
  return url.pathname + (hasParameters(hashRoute) ? '' : hashRoute);
}

// A hash with parameters is an OAuth callback's tokens (#/access_token=…), not a route, and the sign that joins
// them may be percent-encoded.
function hasParameters(hashRoute) {
  return /[=&;]|%3d|%26|%3b/i.test(hashRoute);
}

// Redaction runs on the values before serialising: keys stay intact, the output stays valid JSON,
// and a secret holding a quote or a backslash cannot slip past in its escaped form.
function emit(message, extraSecrets = []) {
  const secrets = [...credentialSecrets, ...extraSecrets]
    .filter(secret => typeof secret === 'string' && secret.length > 0)
    .sort((first, second) => second.length - first.length);
  process.stdout.write(`${JSON.stringify(redact(message, secrets))}\n`);
}

// Playwright quotes the URLs it was asked to open, query and fragment included, and a seed URL may hold a token
// there: an error reaches the output with every URL cut back to its origin and path. A hash route (#/orders) stays,
// as in routeOf; a fragment with parameters (an OAuth callback's tokens) does not.
export function messageOf(error, fallback) {
  const text = error instanceof Error ? error.message : fallback;
  return text.replace(/https?:\/\/[^\s"<>]+/gi, match => {
    // The sentence's own punctuation after an address is not part of it, and a quote inside a path is.
    let end = match.length;
    while (end > 0 && ")'.,;:".includes(match[end - 1])) end -= 1;
    const tail = match.slice(end);
    const address = match.slice(0, end);
    const cut = address.search(/[?#]/);
    if (cut === -1) return match;
    const hash = address.indexOf('#');
    const route = hash === -1 ? '' : /^#!?\/[^?]*/.exec(address.slice(hash))?.[0] ?? '';
    return address.slice(0, cut) + (hasParameters(route) ? '' : route) + tail;
  });
}

function safeLocation(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return { origin: url.origin, path: routeOf(url) };
  } catch {
    return { origin: 'unknown', path: 'unknown' };
  }
}

function originOf(rawUrl) {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return 'unknown';
  }
}

function traceAuth(options, event, details = {}) {
  if (options.diagnosticAuth) {
    emit({ type: 'auth_trace', at: new Date().toISOString(), event, ...details });
  }
}

function isVisible(locator) {
  return locator.isVisible().catch(() => false);
}

function printHelp() {
  console.log('Usage: node bdd-rescan-cli.mjs [options]');
  console.log('Options: --project-root PATH --profile PATH --artifacts PATH --seed PATH --manifest PATH');
  console.log('        --username-var NAME --password-var NAME --auth-timeout SECONDS');
  console.log('        --headed --check-config --diagnostic-auth');
  console.log('Reads JSON-line browser commands from stdin after authenticating with seed.yaml.');
  console.log(`Before first use: ${installCommand()}`);
}

function configOutput(config) {
  const { usernameVar, passwordVar } = config.options;
  return {
    valid: true,
    // Origin and path only: a query or a fragment of the seed value may hold a token.
    base_url: config.baseUrl.origin + config.baseUrl.pathname,
    auth_entry_path: routeOf(config.authEntryUrl),
    login_path: routeOf(config.loginUrl),
    login_controls: config.loginTestIds ? 'seed' : 'detected-at-runtime',
    ...(config.loginTestIds ? { login_test_ids: config.loginTestIds } : {}),
    auth_marker_test_ids: config.authMarkerIds,
    test_id_attribute: config.testIdAttribute,
    credentials_source_type: config.credentialsSourceType,
    ...(config.credentialsSourceVariable ? { credentials_source_variable: config.credentialsSourceVariable } : {}),
    credentials_file_present: Boolean(config.credentialsPath && existsSync(config.credentialsPath)),
    credentials_in_environment: Boolean(process.env[usernameVar] && process.env[passwordVar]),
    auth_allowed_origins: config.authAllowedOrigins,
    manifest_present: Boolean(config.manifest),
    route_count: config.manifest?.routes.length ?? 0,
    not_scanned_count: config.manifest?.routes.filter(route => route.scan_status === 'not_scanned').length ?? 0,
  };
}

async function readCredentials(config) {
  const { usernameVar, passwordVar } = config.options;
  let username = process.env[usernameVar] || undefined;
  let password = process.env[passwordVar] || undefined;
  let fileRead = false;
  if ((!username || !password) && config.credentialsPath) {
    const { parse: parseEnv } = dependency('dotenv');
    try {
      const fileValues = parseEnv(await readFile(config.credentialsPath, 'utf8'));
      username ||= fileValues[usernameVar];
      password ||= fileValues[passwordVar];
      fileRead = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw new Error(`Unable to read the credentials_source file: ${error?.code ?? 'read error'}.`);
    }
  }
  return { username, password, fileRead };
}

// A login id equal to a credential means the secret was written into seed.yaml: refuse it before it is printed.
async function assertLoginIdsAreNotCredentials(config) {
  if (!config.loginTestIds) return;
  const { username, password } = await readCredentials(config);
  const credentials = new Set([username, password].filter(Boolean));
  if (Object.values(config.loginTestIds).some(testId => credentials.has(testId))) {
    throw new Error('seed.yaml app.login_test_ids holds a credential value; it must name test ids. Values were not printed.');
  }
}

// Whatever the credential sources hold is kept for redaction, also when this sign-in needs none of it: the user may
// complete it at an identity provider, and the app then shows the configured username all the same.
async function registerCredentials(config) {
  const credentials = await readCredentials(config);
  if (credentials.username) credentialSecrets.add(credentials.username);
  if (credentials.password) credentialSecrets.add(credentials.password);
  return credentials;
}

async function loadCredentials(config) {
  const { usernameVar, passwordVar } = config.options;
  const { username, password, fileRead } = await registerCredentials(config);
  traceAuth(config.options, 'credentials_resolved', {
    credentials_source_type: config.credentialsSourceType,
    credentials_source_variable: config.credentialsSourceVariable,
    credentials_file_read: fileRead,
    username_variable: usernameVar,
    username_present: Boolean(username),
    password_variable: passwordVar,
    password_present: Boolean(password),
  });
  if (!username || !password) {
    throw new Error(
      `${usernameVar} or ${passwordVar} is missing from the environment and the credentials_source file. Values were not printed.`,
    );
  }
  return { username, password };
}

function createNavigationGuard(config, options) {
  const allowedOrigins = new Set([config.baseUrl.origin, ...config.authAllowedOrigins]);
  const blocked = [];
  const redirected = [];
  const formFailures = [];
  const formAnswers = [];
  const formHops = [];
  const formWindows = [];
  let lastDocument = null;
  let signingIn = true;
  const isAllowed = rawUrl => {
    try {
      const url = new URL(rawUrl);
      return url.protocol === 'about:' || allowedOrigins.has(url.origin);
    } catch {
      return false;
    }
  };
  const isTopLevel = request => {
    try {
      return request.frame().parentFrame() === null;
    } catch {
      // A popup's first navigation is issued before its frame exists: it is a new top-level page.
      return request.isNavigationRequest();
    }
  };
  const drain = list => [...new Set(list.splice(0))];
  // The page a request belongs to; unknown when its frame does not exist yet, as for a popup's first hops.
  const pageOf = request => {
    try {
      return request.frame().page();
    } catch {
      return null;
    }
  };
  let browserContext = null;
  // The origins that pages of the context reached although they are not allowed, and the pages that reached them:
  // after a server redirect, or because the page is there. Takes the redirects seen so far. A popup's own hops
  // name no page (it has no frame yet, and Playwright creates its page only when its response starts to load), so
  // such a popup is found by where it is, at this call or a later one.
  const collectEscapes = candidates => {
    const hops = redirected.splice(0);
    const origins = hops.map(hop => hop.origin);
    const pages = new Set(hops.map(hop => hop.page).filter(Boolean));
    for (const candidate of candidates) {
      const current = candidate.url();
      // about:blank and the browser's own error page have no origin to escape to.
      if (/^https?:/i.test(current) && !isAllowed(current)) {
        origins.push(originOf(current));
        pages.add(candidate);
      }
    }
    return { origins: [...new Set(origins)], pages: [...pages] };
  };
  // The browser follows the redirect hops of a form unasked and sends its body again. Two kinds of form go out on
  // its own network and not through the route below: a form in a subframe (a login form may target an iframe), and,
  // after the login, a multipart form (a file upload), whose file parts Node would not see. The answer is stopped in
  // the browser instead, before the hop is followed: a 307 or 308 that sends a request with a body to another origin
  // is cancelled, the page stays where it was, and the next reply reports it. Every document of the page is checked,
  // subframes included. The check is in place for a page from its start, but not for the first request of a window
  // that a page just opened: a multipart form sent there is refused (see the route).
  const watched = new WeakSet();
  const checks = new WeakMap();
  const protect = page => {
    if (!checks.has(page)) checks.set(page, refuseBodyRedirects(page));
    return checks.get(page);
  };
  const refuseBodyRedirects = async page => {
    let session;
    try {
      session = await browserContext.newCDPSession(page);
    } catch {
      traceAuth(options, 'form_guard_unavailable', {});
      return;
    }
    session.on('Fetch.requestPaused', event => {
      const { requestId, request, responseStatusCode: status } = event;
      const location = event.responseHeaders?.find(header => header.name.toLowerCase() === 'location')?.value;
      const resendsBody = Boolean(location) && [307, 308].includes(status) && !['GET', 'HEAD'].includes(request.method);
      let target = null;
      try {
        if (resendsBody) target = new URL(location, request.url);
      } catch {
        // An address the runner cannot read is not one it can call safe: it is refused below.
      }
      if (resendsBody && (!target || target.origin !== originOf(request.url))) {
        formHops.push({ sent: safeLocation(request.url).path, status, origin: target?.origin ?? 'an address the runner cannot read' });
        traceAuth(options, 'form_redirect_cross_origin', target ? safeLocation(target.href) : {});
        // A 204 leaves the page where it was; if the browser refuses it, the request fails instead of being followed.
        session.send('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: [], body: '' })
          .catch(() => session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }))
          .catch(() => undefined);
        return;
      }
      session.send('Fetch.continueResponse', { requestId }).catch(() => undefined);
    });
    await session.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }] })
      .then(() => watched.add(page), () => traceAuth(options, 'form_guard_unavailable', {}));
  };

  return {
    isAllowed,
    // Context-level, so popups and new tabs are covered too. A 204 answer cancels the navigation and leaves the
    // page where it was; aborting would replace it with the browser's error page.
    async install(context) {
      browserContext = context;
      context.on('page', page => void protect(page));
      const block = async (route, url) => {
        blocked.push(originOf(url));
        traceAuth(options, 'navigation_blocked', safeLocation(url));
        await route.fulfill({ status: 204, body: '' });
      };
      // A submitted form is sent by the runner itself: on a 307 or 308 the browser would send its body again,
      // credentials included, and Playwright lets the browser follow every redirect hop after the first without
      // asking the route. The runner follows those hops one by one and stops one that leaves the allowed origins
      // before it is sent. Other navigations keep the browser's own network stack (company CAs, proxies,
      // integrated sign-on, file uploads); their redirects are caught right after the fact.
      // A form the runner cannot send is never handed to the browser: Node may already have sent it (a reset after
      // the server read it), and the browser would send it again, without the hop check. It is stopped, and the next
      // command or the login reports why.
      // Until the login is confirmed every form goes this way, multipart too: page content can set a login form's
      // enctype, and a login form has no files to lose. Afterwards a multipart form (a file upload) keeps the
      // browser's network, which sends the file parts Node would not see; its redirects are stopped by the page's
      // check (refuseBodyRedirects).
      const sendsForm = request => !['GET', 'HEAD'].includes(request.method())
        && (signingIn || !/^multipart\//i.test(request.headers()['content-type'] ?? ''));
      await context.route('**/*', async route => {
        const request = route.request();
        if (!request.isNavigationRequest() || !isTopLevel(request)) {
          await route.continue();
          return;
        }
        if (!isAllowed(request.url())) {
          await block(route, request.url());
          return;
        }
        if (!sendsForm(request)) {
          // A multipart form goes on the browser's network. Its page must be checked for redirects already: a window
          // that was just opened (its first request has no page yet, or the page is still blank) is not, so the form
          // is not sent there.
          const page = pageOf(request);
          if (!['GET', 'HEAD'].includes(request.method()) && (!page || !watched.has(page) || page.url() === 'about:blank')) {
            formWindows.push(safeLocation(request.url()).path);
            traceAuth(options, 'form_window_unwatched', safeLocation(request.url()));
            await route.fulfill({ status: 204, body: '' });
            return;
          }
          await route.continue();
          return;
        }
        let response;
        try {
          response = await route.fetch({ maxRedirects: 0 });
        } catch (error) {
          formFailures.push(String(error?.message ?? error).split('\n')[0]);
          traceAuth(options, 'form_not_sent', safeLocation(request.url()));
          await route.abort('failed');
          return;
        }
        let url = request.url();
        const formOrigin = originOf(url);
        let target = null;
        for (let hop = 0; ; hop += 1) {
          const status = response.status();
          const location = status >= 300 && status < 400 ? response.headers().location : undefined;
          target = location ? new URL(location, url).href : null;
          if (target && !isAllowed(target)) {
            await block(route, target);
            return;
          }
          // The allowlist is for the browser's own sign-in navigation. A 307 or 308 makes the body travel again, so it
          // never leaves the origin the form was sent to, an approved identity provider included. A 301, 302 or 303
          // turns the request into a GET without the body: the browser may follow it to any allowed origin.
          if (target && [307, 308].includes(status) && originOf(target) !== formOrigin) {
            formHops.push({ sent: safeLocation(request.url()).path, status, origin: originOf(target) });
            traceAuth(options, 'form_redirect_cross_origin', safeLocation(target));
            await route.fulfill({ status: 204, body: '' });
            return;
          }
          if (!target || ![307, 308].includes(status)) break;
          if (hop >= maxFormRedirects) {
            traceAuth(options, 'form_redirect_limit', safeLocation(url));
            await route.abort('failed');
            return;
          }
          url = target;
          try {
            response = await route.fetch({ url, maxRedirects: 0 });
          } catch (error) {
            formFailures.push(String(error?.message ?? error).split('\n')[0]);
            traceAuth(options, 'form_redirect_failed', safeLocation(url));
            await route.abort('failed');
            return;
          }
        }
        // The fetched body is already decoded, and its cookies are already in the context, which shares one store.
        const headers = Object.fromEntries(Object.entries(response.headers())
          .filter(([name]) => !['content-encoding', 'content-length', 'transfer-encoding', 'set-cookie'].includes(name)));
        // A page answered after a 307 or 308 cannot be shown at the first URL: its relative links and its address
        // would be wrong. The navigation is cancelled and the next command or the login reports it.
        if (!target && url !== request.url()) {
          formAnswers.push({ sent: safeLocation(request.url()).path, answered: safeLocation(url).path, status: response.status() });
          traceAuth(options, 'form_answer_elsewhere', safeLocation(url));
          await route.fulfill({ status: 204, body: '' });
          return;
        }
        // The browser gets the last hop's redirect for the first URL: a relative Location must not resolve against it.
        if (target) headers.location = target;
        await route.fulfill({ response, headers });
      });
      // A route handler sees only the first URL of a redirect chain: watch the later hops here.
      context.on('request', request => {
        if (request.redirectedFrom() && request.isNavigationRequest() && isTopLevel(request) && !isAllowed(request.url())) {
          redirected.push({ origin: originOf(request.url()), page: pageOf(request) });
        }
      });
    },
    drainBlocked() {
      return drain(blocked);
    },
    // The reason a form could not be sent, as an error that names the fix; null when every form went out.
    formFailure() {
      const reasons = drain(formFailures);
      if (!reasons.length) return null;
      return runtimeUnavailable(
        `A form could not be sent by the runner (${reasons.join('; ')}). The browser did not send it either, but the server may have received it once: check before sending it again.`,
        'If Node does not trust a company certificate, set NODE_EXTRA_CA_CERTS to that certificate file (or, on Node 22.15 or newer, NODE_OPTIONS=--use-system-ca) and start the runner again. If the sign-in needs the browser\'s own proxy or integrated sign-on, the CLI cannot send it: use backend=mcp.',
      );
    },
    // A form the server answered at another address than the one it was sent to, as an error; null when none.
    formAnswerElsewhere() {
      const [answer] = drain(formAnswers);
      if (!answer) return null;
      return new Error(
        `The form sent to ${answer.sent} was answered at ${answer.answered} (HTTP ${answer.status}) after a 307 or 308 `
        + 'redirect, and the runner cannot show that answer at its own address. The server may have accepted the form: check before '
        + 'sending it again. An answer that redirects (302 or 303) to that page works; otherwise the user can choose backend=mcp.',
      );
    },
    // A form that a 307 or 308 redirect sent on to another origin, as an error; null when none. Nothing was sent there.
    formHopRefused() {
      const [hop] = drain(formHops);
      if (!hop) return null;
      return new Error(
        `The form sent to ${hop.sent} was redirected (HTTP ${hop.status}) to ${hop.origin}. A form is never re-sent to another `
        + 'origin, not even one in app.auth_allowed_origins, because its body, the credentials of a login included, would '
        + 'go with it. The server that redirected it may have accepted the form: check before sending it again. If the app '
        + 'needs that hop, the CLI cannot send it: use backend=mcp.',
      );
    },
    // A form that would have gone to a window the runner cannot watch for redirects, as an error; null when none.
    formWindowRefused() {
      const [sent] = drain(formWindows);
      if (!sent) return null;
      return new Error(
        `The form sent to ${sent} was not sent: the runner cannot watch its window for a redirect that would send the form `
        + 'on to another origin (a form that opens in a new window cannot be watched). Submit the form in the same tab '
        + '(no target attribute), or use backend=mcp.',
      );
    },
    // What went wrong with a submitted form, as an error to throw; null when every form went out and was answered in place.
    formProblem() {
      return this.formFailure() ?? this.formHopRefused() ?? this.formWindowRefused() ?? this.formAnswerElsewhere();
    },
    signedIn() {
      signingIn = false;
    },
    // The check for a page, in place when this resolves; the pages that the context opens get theirs on their own.
    protect,
    // Watches the page's own documents: the status of the last one tells an error page from the app.
    watch(page) {
      page.on('response', response => {
        const request = response.request();
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
          lastDocument = { status: response.status(), url: response.url() };
        }
      });
    },
    // The status of the document the page shows now. A single-page app that moved to another route on its own
    // shows a document that no response told the status of.
    documentStatus(page) {
      if (!lastDocument) return null;
      const withoutHash = rawUrl => {
        const url = new URL(rawUrl);
        url.hash = '';
        return url.href;
      };
      return withoutHash(lastDocument.url) === withoutHash(page.url()) ? lastDocument.status : null;
    },
    // Origins the page reached although they are not allowed.
    drainEscapes(page) {
      return collectEscapes([page]).origins;
    },
    // Every page of the context is checked, popups included: the page that reached an unapproved origin is
    // cleared, a popup is closed, and the page the command works on is left alone when it is not the one that went off.
    async enforce(page) {
      const failure = this.formProblem();
      if (failure) throw failure;
      const { origins, pages } = collectEscapes(browserContext.pages());
      if (!origins.length) return;
      for (const offender of pages) {
        if (offender === page) await page.goto('about:blank').catch(() => undefined);
        else await offender.close().catch(() => undefined);
      }
      throw new Error(
        `Navigation reached ${origins.join(', ')}, which is neither app.base_url nor in app.auth_allowed_origins; `
        + 'the page that went there is cleared, or closed if it is a popup. Use goto to return to the app.',
      );
    },
  };
}

function authOriginError(origins) {
  return new Error(
    `Login navigated to ${origins.join(', ')}, which is not in app.auth_allowed_origins. If it is the identity `
    + 'provider, ask the user to confirm its exact origin and add it there.',
  );
}

// A test id can repeat (list rows, a hidden mobile copy): commands act on its first visible match.
function firstVisible(locator) {
  return locator.filter({ visible: true }).first();
}

function fillable(page, testId) {
  const target = page.getByTestId(testId);
  return firstVisible(target.and(page.locator(editableSelector)).or(target.locator(editableSelector)));
}

// The inner button is clicked only when the test id sits on a custom-element wrapper around exactly one button;
// a row, card or toolbar with a test id is clicked itself.
async function clickable(page, testId) {
  const target = firstVisible(page.getByTestId(testId));
  // The button is tagged and found by the tag: a locator would also reach buttons in the wrapper's shadow root.
  // Each click has its own tag value, as a tag left inside a shadow root cannot be found to clear it.
  const token = String(++clickCount);
  const wrapsOneButton = await target.evaluate((element, [tag, value]) => {
    const buttons = element.querySelectorAll('button');
    if (!element.localName.includes('-') || buttons.length !== 1) return false;
    buttons[0].setAttribute(tag, value);
    return true;
  }, [clickTag, token], { timeout: readyTimeout });
  return wrapsOneButton ? page.locator(`[${clickTag}="${token}"]`) : target;
}

function passwordControl(config, page) {
  return config.loginTestIds
    ? fillable(page, config.loginTestIds.password)
    : page.locator('input[type="password"]:visible').first();
}

async function readAuthState(config, page, guard) {
  const url = new URL(page.url());
  if (url.origin === config.baseUrl.origin) {
    if (await isVisible(passwordControl(config, page))) return { kind: 'form' };
    if (routeOf(url) === routeOf(config.authEntryUrl)) return { kind: 'authenticated', status: guard.documentStatus(page) };
    return { kind: 'pending' };
  }
  if (config.authAllowedOrigins.includes(url.origin)) return { kind: 'identity-provider', origin: url.origin };
  return { kind: 'pending' };
}

async function waitForAuthState(config, page, guard, timeout, accepted) {
  const deadline = Date.now() + timeout;
  let authenticatedSince = null;
  for (;;) {
    const failure = guard.formProblem();
    if (failure) throw failure;
    const escaped = [...guard.drainEscapes(page), ...guard.drainBlocked()];
    if (escaped.length) throw authOriginError([...new Set(escaped)]);
    const state = await readAuthState(config, page, guard);
    if (state.kind === 'authenticated') {
      // A single-page app may render its login form after the route loads: accept only a settled state.
      authenticatedSince ??= Date.now();
      if (accepted.includes('authenticated') && Date.now() - authenticatedSince >= authenticatedSettleTime) {
        // A route guard may still be asking the server for the session: let the network settle, then look again.
        await page.waitForLoadState('networkidle', { timeout: readyTimeout }).catch(() => undefined);
        const settled = await readAuthState(config, page, guard);
        if (settled.kind === 'authenticated') {
          // A form that failed while the network settled is reported here, not as the first command's error.
          const late = guard.formProblem();
          if (late) throw late;
          // An error page has no login form either. A visible auth marker shows the app behind a status the host
          // sends on purpose, for example a single-page shell served with a 404.
          if (settled.status >= 400 && !(await anyMarkerVisible(config, page))) {
            throw new Error(
              `The app answered HTTP ${settled.status} at ${safeLocation(page.url()).path}, so no session was confirmed. `
              + 'Check that the app is running and that app.auth_entry_path and app.login_path in seed.yaml are right; '
              + 'if the host sends that status for the app on purpose, set app.auth_marker_test_ids.',
            );
          }
          return state;
        }
        authenticatedSince = null;
      }
    } else {
      authenticatedSince = null;
      if (accepted.includes(state.kind)) return state;
    }
    if (Date.now() >= deadline) return state;
    await page.waitForTimeout(pollInterval);
  }
}

// The detected controls are tagged and then located by the tag: an index would count differently in Playwright,
// whose CSS pierces open shadow roots, and in querySelectorAll, which does not.
const loginTag = 'data-living-doc-login';

async function detectLoginControls(page) {
  const found = await page.evaluate(tag => {
    for (const element of document.querySelectorAll(`[${tag}]`)) element.removeAttribute(tag);
    const visible = element => {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const follows = (first, second) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    const inputs = [...document.querySelectorAll('input')];
    const password = inputs.find(input => input.type === 'password' && visible(input));
    if (!password) return null;
    const username = inputs
      .filter(input => ['text', 'email', 'tel'].includes(input.type) && visible(input) && follows(input, password))
      .filter(input => !password.form || input.form === password.form)
      .at(-1);
    if (!username) return null;
    const buttons = [...document.querySelectorAll('button, input[type="submit"], input[type="image"]')];
    const formButtons = password.form
      ? buttons.filter(button => button.form === password.form && visible(button) && ['submit', 'image'].includes(button.type))
      : [];
    // A form may also hold a single sign-on button: the one after the password field submits the password.
    const submit = formButtons.find(button => follows(password, button)) ?? formButtons[0]
      ?? buttons.find(button => visible(button) && follows(password, button)
        && /^(log ?in|sign ?in|submit|continue|next)$/i.test((button.innerText || button.value || '').trim()));
    username.setAttribute(tag, 'username');
    password.setAttribute(tag, 'password');
    submit?.setAttribute(tag, 'submit');
    return { submit: Boolean(submit) };
  }, loginTag);
  if (!found) {
    throw new Error(
      'No login form was detected (a visible password field with a username field before it). '
      + 'Set app.login_test_ids in seed.yaml.',
    );
  }
  return {
    username: page.locator(`[${loginTag}="username"]`),
    password: page.locator(`[${loginTag}="password"]`),
    submit: found.submit ? page.locator(`[${loginTag}="submit"]`) : null,
  };
}

// Without a submit id, Enter would submit with the form's first submit button, which may be single sign-on:
// the submit button after the password field is the password form's own.
async function submitAfter(page, password) {
  const found = await password.evaluate((input, tag) => {
    for (const tagged of document.querySelectorAll(`[${tag}="submit"]`)) tagged.removeAttribute(tag);
    const shown = element => element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0;
    const submits = [...(input.form?.elements ?? [])].filter(element => ['submit', 'image'].includes(element.type) && shown(element));
    const button = submits.find(element => input.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) ?? submits[0];
    button?.setAttribute(tag, 'submit');
    return Boolean(button);
  }, loginTag, { timeout: readyTimeout });
  return found ? page.locator(`[${loginTag}="submit"]`) : null;
}

async function loginControls(config, page) {
  if (!config.loginTestIds) return detectLoginControls(page);
  const password = fillable(page, config.loginTestIds.password);
  return {
    username: fillable(page, config.loginTestIds.username),
    password,
    submit: config.loginTestIds.submit ? await clickable(page, config.loginTestIds.submit) : await submitAfter(page, password),
  };
}

// Checked right before each credential is typed: a page that moved to another origin never receives one.
function assertOnAppOrigin(config, page) {
  const origin = originOf(page.url());
  if (origin !== config.baseUrl.origin) {
    throw new Error(`The login page moved to ${origin} before the credentials were filled; none were filled.`);
  }
}

// A marker id may repeat on the page, for example in a hidden mobile menu: the first visible one counts.
function visibleMarker(page, testId) {
  return firstVisible(page.getByTestId(testId));
}

async function anyMarkerVisible(config, page) {
  for (const testId of config.authMarkerIds) {
    if (await isVisible(visibleMarker(page, testId))) return true;
  }
  return false;
}

async function authenticate(config, page, guard) {
  const formTimeout = config.options.authTimeout ?? defaultAuthTimeout;
  const interactiveTimeout = config.options.authTimeout ?? defaultInteractiveAuthTimeout;
  traceAuth(config.options, 'navigation_start', safeLocation(config.loginUrl.href));
  try {
    await page.goto(config.loginUrl.href, { waitUntil: 'domcontentloaded' });
  } catch (error) {
    const escaped = [...guard.drainBlocked(), ...guard.drainEscapes(page)];
    if (escaped.length) throw authOriginError([...new Set(escaped)]);
    throw error;
  }

  let state = await waitForAuthState(config, page, guard, readyTimeout, ['form', 'identity-provider', 'authenticated']);
  traceAuth(config.options, 'auth_state', { ...safeLocation(page.url()), state: state.kind });
  let authMethod = 'existing-session';

  if (state.kind === 'form') {
    const { username, password } = await loadCredentials(config);
    const controls = await loginControls(config, page);
    assertOnAppOrigin(config, page);
    await controls.username.fill(username);
    assertOnAppOrigin(config, page);
    await controls.password.fill(password);
    if (controls.submit) await controls.submit.click();
    else await controls.password.press('Enter');
    authMethod = 'form-login';
    traceAuth(config.options, 'login_submitted', { submit: controls.submit ? 'button' : 'enter' });
    state = await waitForAuthState(config, page, guard, formTimeout, ['identity-provider', 'authenticated']);
    if (state.kind === 'form') {
      throw new Error(
        `Authentication was not confirmed: the login form is still shown at ${safeLocation(page.url()).path}. `
        + 'Check the credentials in credentials_source and the login controls; values were not printed.',
      );
    }
  }

  if (state.kind === 'identity-provider') {
    // The runner fills credentials on the app's own origin only; an identity provider is the user's to complete.
    if (!config.options.headed) {
      throw new Error(
        `The login continues at the identity provider ${state.origin}. Re-run with --headed and complete the `
        + 'sign-in in the browser window.',
      );
    }
    emit({ type: 'auth_interaction_required', origin: state.origin, timeout_seconds: interactiveTimeout / 1000 });
    authMethod = authMethod === 'form-login' ? 'form-login+identity-provider' : 'identity-provider';
    state = await waitForAuthState(config, page, guard, interactiveTimeout, ['authenticated']);
  }

  if (state.kind !== 'authenticated') {
    throw new Error(
      `Authentication was not confirmed at ${routeOf(config.authEntryUrl)}; reached ${safeLocation(page.url()).path}. `
      + 'Set app.login_path in seed.yaml if the login page is elsewhere.',
    );
  }
  if (config.authMarkerIds.length) {
    try {
      await Promise.any(config.authMarkerIds.map(testId =>
        visibleMarker(page, testId).waitFor({ state: 'visible', timeout: readyTimeout }),
      ));
    } catch {
      throw new Error(
        `Authenticated shell not confirmed at ${safeLocation(page.url()).path}: none of app.auth_marker_test_ids is visible.`,
      );
    }
  }
  return authMethod;
}

// secretSlugs: the slugs of this session's credentials, taken out of a suggested id before it is cut to 40 characters,
// so a secret that straddles the cut cannot leave a prefix behind.
function scanPage(page, attribute, secretSlugs) {
  return page.evaluate(([testIdAttribute, secrets]) => {
    // Native controls, ARIA widgets, and custom controls that take focus or text without either.
    const nativeSelector = 'button,a[href],input:not([type="hidden"]),select,textarea,'
      + '[role="button"],[role="link"],[role="tab"],[role="menuitem"]';
    const candidateSelector = `${nativeSelector},[tabindex]:not([tabindex="-1"]),[contenteditable]:not([contenteditable="false"])`;
    // Open shadow roots are scanned too, as Playwright's locators reach into them.
    const deepQuery = (root, selector) => {
      const found = [...root.querySelectorAll(selector)];
      for (const host of [root, ...root.querySelectorAll('*')]) {
        if (host.shadowRoot) found.push(...deepQuery(host.shadowRoot, selector));
      }
      return found;
    };
    const parentOf = element => element.parentElement ?? element.getRootNode().host ?? null;
    const closestAcross = (element, matches) => {
      for (let node = parentOf(element); node; node = parentOf(node)) if (matches(node)) return node;
      return null;
    };
    const visible = element => {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    // The same rule as routeOf in the runner, which cannot be passed into the page.
    const routeOf = url => {
      const hashRoute = /^#!?\/[^?]*/.exec(url.hash)?.[0] ?? '';
      return url.pathname + (/[=&;]/.test(hashRoute) ? '' : hashRoute);
    };
    // A wrapper with display: contents has no box of its own; it shows through its children, those in its open
    // shadow root included (element.children leaves them out).
    const shown = element => visible(element)
      || (window.getComputedStyle(element).display === 'contents'
        && [...(element.shadowRoot?.children ?? []), ...element.children].some(shown));
    const labelOf = element => {
      const associatedLabel = element.labels?.[0]?.innerText?.trim();
      const text = element.innerText?.trim().replace(/\s+/g, ' ');
      return element.getAttribute('aria-label') || associatedLabel || element.getAttribute('placeholder') || text || null;
    };
    // A control is covered by its own test id, or by a custom-element wrapper around it and nothing else.
    // A page, layout, row or card with a test id covers none of the controls inside it.
    const hiddenFromUsers = element => element.matches('[aria-hidden="true"],[inert]')
      || Boolean(closestAcross(element, node => node.matches('[aria-hidden="true"],[inert]')));
    // A focusable or editable element without a native or ARIA role is a control only when it holds none and has
    // a real box: a scroll container or a focus-trap sentinel is not.
    const isControl = element => {
      if (element.matches(nativeSelector)) return true;
      const rect = element.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1 && deepQuery(element, candidateSelector).length === 0;
    };
    const shadowHostOf = node => (node.getRootNode() instanceof ShadowRoot ? node.getRootNode().host : null);
    const covered = element => {
      if (element.hasAttribute(testIdAttribute)) return true;
      // A control inside the shadow tree of a component with a test id belongs to that component.
      for (let host = shadowHostOf(element); host; host = shadowHostOf(host)) {
        if (host.hasAttribute(testIdAttribute)) return true;
      }
      const holder = closestAcross(element, node => node.hasAttribute(testIdAttribute));
      return Boolean(holder) && holder.localName.includes('-') && holder.querySelectorAll(candidateSelector).length === 1;
    };
    // The tab an element sits on: the ARIA tab that labels or controls its tab panel.
    const tabOf = element => {
      const panel = closestAcross(element, node => node.getAttribute('role') === 'tabpanel');
      if (!panel) return null;
      const root = panel.getRootNode();
      const labelledBy = panel.getAttribute('aria-labelledby')?.split(/\s+/)[0];
      const tab = (labelledBy && root.getElementById(labelledBy))
        || (panel.id && root.querySelector(`[role="tab"][aria-controls~="${CSS.escape(panel.id)}"]`));
      return tab ? (tab.innerText?.trim().replace(/\s+/g, ' ') || tab.getAttribute('aria-label') || null) : null;
    };
    const elements = deepQuery(document, `[${testIdAttribute}]`)
      .filter(shown)
      .map(element => {
        const tab = tabOf(element);
        return {
          test_id: element.getAttribute(testIdAttribute),
          tag: element.localName,
          label: labelOf(element),
          ...(tab ? { tab } : {}),
        };
      });
    const usedIds = new Set(elements.map(element => element.test_id));
    const coverageGaps = deepQuery(document, candidateSelector)
      .filter(element => visible(element) && !hiddenFromUsers(element) && isControl(element) && !covered(element))
      .map((element, index) => {
        const tag = element.localName;
        const label = labelOf(element);
        const text = element.innerText?.trim().replace(/\s+/g, ' ');
        const ariaLabel = element.getAttribute('aria-label');
        const placeholder = element.getAttribute('placeholder');
        // Every gap carries a descriptor the manifest schema accepts: the implicit role of a link, the type of a control.
        const role = element.getAttribute('role') || (tag === 'a' ? 'link' : null);
        const type = element.getAttribute('type') || (['button', 'input', 'select', 'textarea'].includes(tag) ? element.type : null);
        const descriptor = label || ariaLabel || placeholder || text || type || role || tag;
        // Accents are dropped, not the letter ("Uložit" is "ulozit"); a label with no Latin letter or digit falls back to the tag.
        const slugOf = text => text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const clean = secrets.reduce((id, secret) => id.split(secret).join('redacted'), slugOf(descriptor));
        const slug = clean.slice(0, 40).replace(/-$/, '') || `${slugOf(tag) || 'control'}-${index + 1}`;
        let suggestedTestId = `missing-${slug}`;
        let suffix = 2;
        while (usedIds.has(suggestedTestId)) suggestedTestId = `missing-${slug}-${suffix++}`;
        usedIds.add(suggestedTestId);
        const tab = tabOf(element);
        // A custom control with no text, label or role still needs a descriptor: an empty label says so.
        const described = text || label || placeholder || ariaLabel || role || type;
        return {
          tag,
          ...(text ? { text } : {}),
          ...(label || !described ? { label: label ?? null } : {}),
          ...(placeholder ? { placeholder } : {}),
          ...(ariaLabel ? { ariaLabel } : {}),
          ...(role ? { role } : {}),
          ...(type ? { type } : {}),
          ...(tab ? { tab } : {}),
          suggested_test_id: suggestedTestId,
        };
      });
    const links = deepQuery(document, 'a[href]')
      .filter(visible)
      .map(element => {
        // An SVG link's href is an SVGAnimatedString, not a string.
        const href = typeof element.href === 'string' ? element.href : element.href?.baseVal;
        if (!href) return null;
        let target;
        try {
          target = new URL(href, location.href);
        } catch {
          return null;
        }
        return target.origin === location.origin
          ? { text: labelOf(element), path: routeOf(target) }
          : null;
      })
      .filter(Boolean);
    return {
      origin: location.origin,
      path: routeOf(new URL(location.href)),
      title: document.title,
      elements,
      coverage_gaps: coverageGaps,
      links,
    };
  }, [attribute, secretSlugs]);
}

// How many elements carry the command's test id, when that is more than the one the command acted on.
async function testIdMatches(page, command) {
  if (!command.test_id) return {};
  const count = await page.getByTestId(command.test_id).count();
  return count > 1 ? { matches: count } : {};
}

// A path is the app's: from an identity-provider page or about:blank it resolves against app.base_url.
function pageBase(page, config) {
  return originOf(page.url()) === config.baseUrl.origin ? page.url() : config.baseUrl.href;
}

async function runCommand(command, page, config) {
  const projectRoot = config.options.projectRoot;
  switch (command.op) {
    case 'status':
      return { type: 'status', ...safeLocation(page.url()), title: await page.title() };
    case 'snapshot': {
      const text = await page.locator('body').innerText().catch(() => '');
      return { type: 'snapshot', ...safeLocation(page.url()), title: await page.title(), text: text.slice(0, 12_000) };
    }
    case 'scan':
      return { type: 'scan', ...await scanPage(page, config.testIdAttribute, [...credentialSecrets].map(slugOf).filter(Boolean)) };
    case 'goto': {
      if (typeof command.path !== 'string') throw new Error('goto requires a path.');
      const destination = new URL(command.path, pageBase(page, config));
      if (destination.origin !== config.baseUrl.origin) throw new Error('goto is limited to the configured app origin.');
      const response = await page.goto(destination.href, { waitUntil: 'domcontentloaded' });
      return { type: 'navigated', ...safeLocation(page.url()), status: response?.status() ?? null, title: await page.title() };
    }
    case 'click': {
      const locator = command.test_id
        ? await clickable(page, command.test_id)
        : command.selector
          ? page.locator(command.selector)
          : command.text
            ? page.getByText(command.text, { exact: false }).first()
            : null;
      if (!locator) throw new Error('click requires test_id, selector, or text.');
      const matches = await testIdMatches(page, command);
      await locator.click();
      return { type: 'clicked', ...safeLocation(page.url()), ...matches };
    }
    case 'fill': {
      if (typeof command.value !== 'string') throw new Error('fill requires a string value.');
      const locator = command.test_id
        ? fillable(page, command.test_id)
        : command.selector
          ? page.locator(command.selector)
          : null;
      if (!locator) throw new Error('fill requires test_id or selector.');
      const matches = await testIdMatches(page, command);
      await locator.fill(command.value);
      return { type: 'filled', test_id: command.test_id ?? null, ...safeLocation(page.url()), ...matches };
    }
    case 'wait': {
      const state = command.state ?? 'visible';
      // Visible and hidden are about the first visible match; attached and detached about any match.
      const locator = command.test_id
        ? (['visible', 'hidden'].includes(state) ? firstVisible(page.getByTestId(command.test_id)) : page.getByTestId(command.test_id).first())
        : command.selector
          ? page.locator(command.selector)
          : null;
      if (!locator) throw new Error('wait requires test_id or selector.');
      // Commands run one at a time: a wait without a limit (Playwright's 0) would block every later one.
      const timeout = command.timeout ?? readyTimeout;
      if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('wait timeout must be a positive number of milliseconds.');
      const matches = await testIdMatches(page, command);
      await locator.waitFor({ state, timeout });
      return { type: 'waited', ...safeLocation(page.url()), ...matches };
    }
    case 'upload': {
      if (typeof command.path !== 'string') throw new Error('upload requires a project-relative fixture path.');
      // Uploads come from the fixtures folder only, so a page cannot ask for any other project file.
      const fixturesPath = path.join(config.artifactsPath, 'fixtures');
      const outsideFixtures = 'upload takes a file inside <bdd_artifacts>/fixtures/, links resolved.';
      const source = path.resolve(projectRoot, command.path);
      if (!isInsideDirectory(fixturesPath, source)) throw new Error(outsideFixtures);
      const relativePath = toPosix(path.relative(projectRoot, source));
      if (!existsSync(source)) throw new Error(`upload fixture not found: ${relativePath}`);
      // The real file counts, so a link cannot lead out of the fixtures or to the credentials.
      const realSource = realpathSync(source);
      if ([source, realSource].some(candidate => path.basename(candidate).startsWith('.env'))) {
        throw new Error('upload refuses .env files.');
      }
      if (!isInsideDirectory(realpathSync(fixturesPath), realSource)) throw new Error(outsideFixtures);
      // A folder would be uploaded whole, past the checks below.
      if (!statSync(realSource).isFile()) throw new Error('upload takes a file, not a folder.');
      if (config.credentialsPath && existsSync(config.credentialsPath)) {
        const [file, credentials] = [statSync(realSource), statSync(config.credentialsPath)];
        if (file.dev === credentials.dev && file.ino === credentials.ino) {
          throw new Error('upload refuses the credentials_source file.');
        }
      }
      const fileInput = 'input[type="file"]';
      const locator = command.test_id
        ? page.getByTestId(command.test_id).and(page.locator(fileInput))
          .or(page.getByTestId(command.test_id).locator(fileInput)).first()
        : command.selector
          ? page.locator(command.selector)
          : null;
      if (!locator) throw new Error('upload requires test_id or selector.');
      await locator.setInputFiles(realSource);
      return { type: 'uploaded', file: relativePath, ...safeLocation(page.url()) };
    }
    case 'screenshot': {
      const directory = path.join(config.artifactsPath, 'screenshots');
      const requested = command.path ?? 'bdd-scan.png';
      if (typeof requested !== 'string' || path.isAbsolute(requested)) {
        throw new Error('screenshot path must be relative to <bdd_artifacts>/screenshots.');
      }
      if (!/\.(png|jpe?g)$/i.test(requested)) throw new Error('screenshot path must end in .png, .jpg or .jpeg.');
      const destination = path.resolve(directory, requested);
      if (!isInsideDirectory(directory, destination)) {
        throw new Error('screenshot path must stay inside <bdd_artifacts>/screenshots.');
      }
      assertNoLinkBelow(directory, destination);
      await mkdir(path.dirname(destination), { recursive: true });
      await page.screenshot({ path: destination, fullPage: true });
      return { type: 'screenshot', path: toPosix(path.relative(projectRoot, destination)) };
    }
    default:
      throw new Error(`Supported ops: ${supportedOps.join(', ')}.`);
  }
}

function commandStartedEvent(command, page, config) {
  const event = { type: 'command_started', at: new Date().toISOString(), op: command.op, current: safeLocation(page.url()) };
  if (command.op === 'goto' && typeof command.path === 'string') {
    try {
      event.destination = safeLocation(new URL(command.path, pageBase(page, config)).href);
    } catch {
      event.destination = { origin: 'unknown', path: 'unknown' };
    }
  } else if (command.test_id) {
    event.target_type = 'test_id';
    event.target = command.test_id;
  } else if (command.selector) {
    event.target_type = 'selector';
  } else if (command.op === 'click' && command.text) {
    event.target_type = 'text';
  }
  return event;
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  const config = await loadConfig(options);
  await assertLoginIdsAreNotCredentials(config);
  if (options.checkConfig) {
    // The check opens no browser, but it still proves the pinned install is there.
    ownDependencyPath('playwright');
    console.log(JSON.stringify(configOutput(config), null, 2));
    return;
  }
  // Redaction takes what the sources hold. A source that cannot be read stops no sign-in that needs no credentials;
  // a form login reads them again and reports why it cannot.
  await registerCredentials(config).catch(() => undefined);

  const { chromium, selectors } = dependency('playwright');
  selectors.setTestIdAttribute(config.testIdAttribute);
  let browser;
  try {
    browser = await chromium.launch({ headless: !options.headed });
  } catch (error) {
    throw browserLaunchError(error);
  }
  let context;
  let guard;
  let page;
  try {
    // Requests a service worker answers bypass the context's routes, and with them the navigation guard.
    context = await browser.newContext({
      baseURL: config.baseUrl.href,
      viewport: { width: 1440, height: 900 },
      serviceWorkers: 'block',
    });
    guard = createNavigationGuard(config, options);
    await guard.install(context);
    page = await context.newPage();
    await guard.protect(page);
    guard.watch(page);
  } catch (error) {
    // An open browser keeps the process alive: close it before reporting.
    await browser.close().catch(() => undefined);
    throw error;
  }
  if (options.diagnosticAuth) {
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) traceAuth(options, 'navigation', safeLocation(frame.url()));
    });
    page.on('requestfailed', request => {
      const location = safeLocation(request.url());
      if (location.origin === config.baseUrl.origin) {
        traceAuth(options, 'request_failed', { method: request.method(), path: location.path });
      }
    });
    page.on('response', response => {
      const location = safeLocation(response.url());
      if (location.origin === config.baseUrl.origin && response.status() >= 400) {
        traceAuth(options, 'http_error', {
          method: response.request().method(),
          path: location.path,
          status: response.status(),
        });
      }
    });
  }

  try {
    const authMethod = await authenticate(config, page, guard);
    guard.signedIn();
    const visibleMarkers = [];
    for (const testId of config.authMarkerIds) {
      if (await isVisible(visibleMarker(page, testId))) visibleMarkers.push(testId);
    }
    emit({
      type: 'ready',
      backend: 'cli',
      authenticated: true,
      auth_method: authMethod,
      ...safeLocation(page.url()),
      auth_markers: visibleMarkers,
    });

    const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const line of input) {
      if (!line.trim()) continue;
      let command = null;
      try {
        try {
          command = JSON.parse(line);
        } catch {
          // The parser's message quotes the line, which may hold a fill value.
          throw new Error('Each line must be one JSON object.');
        }
        if (!command || typeof command !== 'object' || Array.isArray(command)) throw new Error('Each line must be one JSON object.');
        emit(commandStartedEvent(command, page, config));
        if (command.op === 'quit') {
          emit({ type: 'closed' });
          break;
        }
        await guard.enforce(page);
        const result = await runCommand(command, page, config);
        await guard.enforce(page);
        const blocked = guard.drainBlocked();
        emit(blocked.length ? { ...result, blocked_navigation: blocked } : result);
      } catch (error) {
        // A fill value is redacted in its own command's error only, so later events are never rewritten by it.
        const blocked = guard.drainBlocked();
        emit(
          {
            type: 'error',
            message: messageOf(error, 'Command failed.'),
            ...(blocked.length ? { blocked_navigation: blocked } : {}),
          },
          command?.op === 'fill' ? [command.value] : [],
        );
      }
    }
    input.close();
  } finally {
    await context.close();
    await browser.close();
  }
}

function isEntryPoint() {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().catch(error => {
    emit({
      type: 'fatal',
      message: messageOf(error, 'The runner failed.'),
      ...(error?.code === RUNTIME_UNAVAILABLE ? { code: RUNTIME_UNAVAILABLE } : {}),
    });
    process.exitCode = 1;
  });
}
