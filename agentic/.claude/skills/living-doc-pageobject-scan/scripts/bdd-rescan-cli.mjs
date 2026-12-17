#!/usr/bin/env node

import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(scriptDirectory, 'package.json'));
const { chromium, selectors } = require('playwright');
const { parse: parseEnv } = require('dotenv');
const { load: loadYaml } = require('js-yaml');
const authTimeout = 45_000;
const readyTimeout = 15_000;
const knownSecrets = new Set();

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
  options.projectRoot = path.resolve(options.projectRoot);
  return options;
}

function resolveProjectPath(projectRoot, candidate) {
  return path.isAbsolute(candidate) ? candidate : path.resolve(projectRoot, candidate);
}

async function loadYamlFile(filePath, label) {
  try {
    return loadYaml(await readFile(filePath, 'utf8')) ?? {};
  } catch (error) {
    throw new Error(`Unable to read ${label} at ${filePath}: ${error.message}`);
  }
}

function routePath(route, baseUrl) {
  try {
    return new URL(route.url, baseUrl).pathname;
  } catch {
    return null;
  }
}

function validateAuthAllowedOrigins(values) {
  if (!Array.isArray(values)) {
    throw new Error('seed.yaml app.auth_allowed_origins must be an array of origins.');
  }
  return [...new Set(values.map(value => {
    if (typeof value !== 'string') {
      throw new Error('Each app.auth_allowed_origins entry must be an HTTP(S) origin.');
    }
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`Invalid auth origin: ${value}`);
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== value || url.username || url.password) {
      throw new Error(`Auth allowlist entry must be an exact HTTP(S) origin without credentials: ${value}`);
    }
    return url.origin;
  }))];
}

function getTestId(route, preferredIds, labelPattern) {
  const elements = Array.isArray(route?.elements) ? route.elements : [];
  const element = elements.find(candidate => preferredIds.includes(candidate.test_id))
    ?? elements.find(candidate => labelPattern.test(candidate.label ?? ''));
  if (element) return element.test_id;
  if (route?.scan_status === 'not_scanned' && preferredIds.length) return preferredIds[0];
  throw new Error(`Required login control not found in manifest route ${route?.url ?? '(unknown)'}.`);
}

async function loadConfig(options) {
  const profilePath = resolveProjectPath(options.projectRoot, options.profilePath);
  let profile = {};
  if (existsSync(profilePath)) {
    profile = await loadYamlFile(profilePath, 'project profile');
  } else if (options.profileExplicit) {
    throw new Error(`Project profile not found at ${profilePath}.`);
  }

  const artifactsPath = resolveProjectPath(
    options.projectRoot,
    options.artifactsPath ?? profile.paths?.bdd_artifacts ?? '.copilot/bdd',
  );
  const seedPath = resolveProjectPath(options.projectRoot, options.seedPath ?? path.join(artifactsPath, 'seed.yaml'));
  const manifestPath = resolveProjectPath(options.projectRoot, options.manifestPath ?? path.join(artifactsPath, 'manifest.json'));
  const [seed, manifest] = await Promise.all([
    loadYamlFile(seedPath, 'seed'),
    readFile(manifestPath, 'utf8').then(JSON.parse).catch(error => {
      throw new Error(`Unable to read manifest at ${manifestPath}: ${error.message}`);
    }),
  ]);

  if (!seed?.app?.base_url || !seed.app.auth_entry_path) {
    throw new Error('seed.yaml must define app.base_url and app.auth_entry_path.');
  }
  if (!Array.isArray(manifest.routes)) throw new Error('manifest.json routes must be an array.');
  const testIdAttribute = seed.test_id_attribute ?? profile.test_id_attribute;
  if (!testIdAttribute) throw new Error('seed.yaml or the project profile must define test_id_attribute.');
  if (profile.test_id_attribute && testIdAttribute !== profile.test_id_attribute) {
    throw new Error('seed.yaml test_id_attribute must match the project profile.');
  }
  if (manifest.test_id_attribute !== testIdAttribute) {
    throw new Error('manifest.json test_id_attribute must match seed.yaml and the project profile.');
  }

  const baseUrl = new URL(seed.app.base_url);
  const authAllowedOrigins = validateAuthAllowedOrigins(seed.app.auth_allowed_origins ?? []);
  const authEntryUrl = new URL(seed.app.auth_entry_path, baseUrl);
  if (authEntryUrl.origin !== baseUrl.origin) {
    throw new Error('auth_entry_path must stay on app.base_url origin.');
  }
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
  if (!credentialsFile) {
    throw new Error(`credentials_source environment variable ${credentialsSourceVariable} is not set.`);
  }
  const credentialsPath = resolveProjectPath(options.projectRoot, credentialsFile);
  const authDomain = seed.business_domains?.find(domain => /authentication/i.test(domain.name));
  const loginPath = authDomain?.route_prefix ?? '/login';
  const loginRoute = manifest.routes.find(route => routePath(route, baseUrl) === routePath({ url: loginPath }, baseUrl));
  const dashboardRoute = manifest.routes.find(route => routePath(route, baseUrl) === authEntryUrl.pathname);
  if (!loginRoute) throw new Error(`Login route ${loginPath} is missing from manifest.json.`);
  if (!dashboardRoute) throw new Error(`Auth entry ${seed.app.auth_entry_path} is missing from manifest.json.`);

  const usernameId = getTestId(loginRoute, ['input-username'], /user(name)?/i);
  const passwordId = getTestId(loginRoute, ['input-password'], /password/i);
  const submitId = getTestId(loginRoute, ['btn-login'], /^(login|sign in)$/i);
  const knownMarkers = ['user-menu-button', 'user-menu', 'profile-menu', 'sidebar-menu'];
  const authMarkerIds = (Array.isArray(dashboardRoute.elements) ? dashboardRoute.elements : [])
    .map(element => element.test_id)
    .filter(testId => knownMarkers.includes(testId));
  if (!authMarkerIds.length) {
    const marker = (dashboardRoute.elements ?? []).find(element => /user|sidebar/i.test(element.label ?? ''));
    if (marker) authMarkerIds.push(marker.test_id);
    else authMarkerIds.push('user-menu-button');
  }

  return {
    options,
    profile,
    seed,
    manifest,
    baseUrl,
    authEntryUrl,
    loginPath,
    loginRoute,
    dashboardRoute,
    testIdAttribute,
    usernameId,
    passwordId,
    submitId,
    authMarkerIds,
    authAllowedOrigins,
    credentialsPath,
    credentialsSourceType: credentialsSourceVariable ? 'environment-file-path' : 'env-file-path',
    credentialsSourceVariable,
  };
}

function emit(message, additionalSecrets = []) {
  let output = JSON.stringify(message);
  for (const secret of [...knownSecrets, ...additionalSecrets].filter(Boolean)) {
    output = output.split(secret).join('[redacted]');
  }
  process.stdout.write(`${output}\n`);
}

function safeLocation(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return { origin: url.origin, path: url.pathname };
  } catch {
    return { origin: 'unknown', path: 'unknown' };
  }
}

function traceAuth(options, event, details = {}) {
  if (options.diagnosticAuth) {
    emit({ type: 'auth_trace', at: new Date().toISOString(), event, ...details });
  }
}

function redactMessage(error, additionalSecrets = []) {
  let message = error instanceof Error ? error.message : 'Command failed.';
  for (const secret of [...knownSecrets, ...additionalSecrets].filter(Boolean)) {
    message = message.split(secret).join('[redacted]');
  }
  return message;
}

function isVisible(locator) {
  return locator.isVisible().catch(() => false);
}

function printHelp() {
  console.log('Usage: node bdd-rescan-cli.mjs [options]');
  console.log('Options: --project-root PATH --profile PATH --artifacts PATH --seed PATH --manifest PATH');
  console.log('        --username-var NAME --password-var NAME --headed --check-config --diagnostic-auth');
  console.log('Reads JSON-line browser commands from stdin after authenticating with seed.yaml.');
  console.log('Run npm install in this skill\'s scripts directory and install Chromium before first use.');
}

function configOutput(config) {
  return {
    valid: true,
    base_url: config.seed.app.base_url,
    auth_entry_path: config.seed.app.auth_entry_path,
    test_id_attribute: config.testIdAttribute,
    login_route: config.loginPath,
    credentials_source_type: config.credentialsSourceType,
    ...(config.credentialsSourceVariable ? { credentials_source_variable: config.credentialsSourceVariable } : {}),
    login_test_ids: [config.usernameId, config.passwordId, config.submitId],
    dashboard_auth_markers: config.authMarkerIds,
    auth_allowed_origins: config.authAllowedOrigins,
    route_count: config.manifest.routes.length,
    not_scanned_count: config.manifest.routes.filter(route => route.scan_status === 'not_scanned').length,
  };
}

async function loadCredentials(config) {
  const credentialText = await readFile(config.credentialsPath, 'utf8');
  const fileValues = parseEnv(credentialText);
  const username = process.env[config.options.usernameVar] ?? fileValues[config.options.usernameVar];
  const password = process.env[config.options.passwordVar] ?? fileValues[config.options.passwordVar];
  if (username) knownSecrets.add(username);
  if (password) knownSecrets.add(password);
  traceAuth(config.options, 'credentials_resolved', {
    credentials_source_type: config.credentialsSourceType,
    credentials_source_variable: config.credentialsSourceVariable,
    username_variable: config.options.usernameVar,
    username_present: Boolean(username),
    password_variable: config.options.passwordVar,
    password_present: Boolean(password),
  });
  if (!username || !password) {
    throw new Error(
      `${config.options.usernameVar} or ${config.options.passwordVar} is missing from credentials_source. Values were not printed.`,
    );
  }
  return { username, password };
}

async function authenticate(config, page) {
  const loginUrl = new URL(config.loginPath, config.baseUrl);
  traceAuth(config.options, 'navigation_start', safeLocation(loginUrl.href));
  await page.goto(loginUrl.href, { waitUntil: 'domcontentloaded' });

  const usernameControl = page.getByTestId(config.usernameId).locator('input').first();
  const passwordControl = page.getByTestId(config.passwordId).locator('input').first();
  await Promise.all([
    usernameControl.waitFor({ state: 'visible', timeout: readyTimeout }).catch(() => undefined),
    passwordControl.waitFor({ state: 'visible', timeout: readyTimeout }).catch(() => undefined),
  ]);
  const loginVisible = await isVisible(usernameControl) && await isVisible(passwordControl);
  traceAuth(config.options, 'login_form_state', { ...safeLocation(page.url()), visible: loginVisible });
  let authMethod = 'existing-session';

  if (loginVisible) {
    const { username, password } = await loadCredentials(config);
    const submitWrapper = page.getByTestId(config.submitId);
    const submitButton = submitWrapper.locator('button').first();
    await usernameControl.fill(username);
    await passwordControl.fill(password);
    const button = await submitButton.count() ? submitButton : submitWrapper;
    await button.click();
    authMethod = 'form-login';
    traceAuth(config.options, 'login_clicked');
    try {
      await page.waitForURL(
        url => url.origin === config.baseUrl.origin && url.pathname === config.authEntryUrl.pathname,
        { timeout: authTimeout },
      );
    } catch {
      throw new Error(`Authentication was not confirmed at ${config.seed.app.auth_entry_path}; inspect the visible login or identity flow.`);
    }
  }

  const currentUrl = new URL(page.url());
  if (currentUrl.origin !== config.baseUrl.origin || currentUrl.pathname !== config.authEntryUrl.pathname) {
    throw new Error(`Expected authenticated route ${config.seed.app.auth_entry_path}, reached ${currentUrl.pathname}.`);
  }
  try {
    await Promise.any(config.authMarkerIds.map(testId =>
      page.getByTestId(testId).waitFor({ state: 'visible', timeout: readyTimeout }),
    ));
  } catch {
    const markerStates = await Promise.all(config.authMarkerIds.map(async testId => ({
      test_id: testId,
      visible: await isVisible(page.getByTestId(testId)),
    })));
    throw new Error(
      `Authenticated shell not confirmed at ${safeLocation(page.url()).path}; auth_markers=${JSON.stringify(markerStates)}.`,
    );
  }
  return authMethod;
}

function scanPage(page, attribute) {
  return page.evaluate(testIdAttribute => {
    const visible = element => {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const labelOf = element => {
      const associatedLabel = element.labels?.[0]?.innerText?.trim();
      const text = element.innerText?.trim().replace(/\s+/g, ' ');
      return element.getAttribute('aria-label') || associatedLabel || element.getAttribute('placeholder') || text || null;
    };
    const elements = [...document.querySelectorAll(`[${testIdAttribute}]`)]
      .filter(visible)
      .map(element => ({
        test_id: element.getAttribute(testIdAttribute),
        tag: element.tagName.toLowerCase(),
        label: labelOf(element),
      }));
    const candidates = [...document.querySelectorAll(
      'button,a[href],input,select,textarea,[role="button"],[role="link"],[role="tab"],[role="menuitem"],cps-button,cps-input,cps-select',
    )];
    const usedIds = new Set(elements.map(element => element.test_id));
    const coverageGaps = candidates
      .filter(element => visible(element) && !element.closest(`[${testIdAttribute}]`))
      .map((element, index) => {
        const label = labelOf(element);
        const text = element.innerText?.trim().replace(/\s+/g, ' ');
        const ariaLabel = element.getAttribute('aria-label');
        const placeholder = element.getAttribute('placeholder');
        const role = element.getAttribute('role');
        const type = element.getAttribute('type');
        const descriptor = label || ariaLabel || placeholder || text || type || role || element.tagName.toLowerCase();
        const slug = descriptor.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
        let suggestedTestId = `missing-${slug || index + 1}`;
        let suffix = 2;
        while (usedIds.has(suggestedTestId)) suggestedTestId = `missing-${slug || index + 1}-${suffix++}`;
        usedIds.add(suggestedTestId);
        return {
          tag: element.tagName.toLowerCase(),
          ...(text ? { text } : {}),
          ...(label ? { label } : {}),
          ...(placeholder ? { placeholder } : {}),
          ...(ariaLabel ? { ariaLabel } : {}),
          ...(role ? { role } : {}),
          ...(type ? { type } : {}),
          suggested_test_id: suggestedTestId,
        };
      });
    const links = [...document.querySelectorAll('a[href]')]
      .filter(visible)
      .map(element => {
        const target = new URL(element.href, location.href);
        return target.origin === location.origin
          ? { text: labelOf(element), path: target.pathname }
          : null;
      })
      .filter(Boolean);
    return {
      origin: location.origin,
      path: location.pathname,
      title: document.title,
      elements,
      coverage_gaps: coverageGaps,
      links,
    };
  }, attribute);
}

async function runCommand(command, page, config) {
  switch (command.op) {
    case 'status':
      return { type: 'status', ...safeLocation(page.url()), title: await page.title() };
    case 'snapshot': {
      const text = await page.locator('body').innerText().catch(() => '');
      return { type: 'snapshot', ...safeLocation(page.url()), title: await page.title(), text: text.slice(0, 12_000) };
    }
    case 'scan':
      return { type: 'scan', ...await scanPage(page, config.testIdAttribute) };
    case 'goto': {
      if (typeof command.path !== 'string') throw new Error('goto requires a path.');
      const destination = new URL(command.path, page.url());
      if (destination.origin !== config.baseUrl.origin) throw new Error('goto is limited to the configured app origin.');
      await page.goto(destination.href, { waitUntil: 'domcontentloaded' });
      return { type: 'navigated', ...safeLocation(page.url()), title: await page.title() };
    }
    case 'click': {
      let locator = command.test_id
        ? page.getByTestId(command.test_id)
        : command.selector
          ? page.locator(command.selector)
          : command.text
            ? page.getByText(command.text, { exact: false }).first()
            : null;
      if (!locator) throw new Error('click requires test_id, selector, or text.');
      if (command.test_id) {
        const innerButton = locator.locator('button').first();
        if (await innerButton.count()) locator = innerButton;
      }
      await locator.click();
      return { type: 'clicked', ...safeLocation(page.url()) };
    }
    case 'fill': {
      if (typeof command.value !== 'string') throw new Error('fill requires a string value.');
      let locator = command.test_id
        ? page.getByTestId(command.test_id)
        : command.selector
          ? page.locator(command.selector)
          : null;
      if (!locator) throw new Error('fill requires test_id or selector.');
      if (command.test_id) {
        const input = locator.locator('input,textarea,[contenteditable="true"]').first();
        if (await input.count()) locator = input;
      }
      await locator.fill(command.value);
      return { type: 'filled', test_id: command.test_id ?? null, ...safeLocation(page.url()) };
    }
    case 'wait': {
      const locator = command.test_id
        ? page.getByTestId(command.test_id)
        : command.selector
          ? page.locator(command.selector)
          : null;
      if (!locator) throw new Error('wait requires test_id or selector.');
      await locator.waitFor({ state: command.state ?? 'visible', timeout: command.timeout ?? readyTimeout });
      return { type: 'waited', ...safeLocation(page.url()) };
    }
    case 'upload': {
      if (typeof command.path !== 'string') throw new Error('upload requires a project-relative fixture path.');
      const source = path.resolve(config.options.projectRoot, command.path);
      const relativePath = path.relative(config.options.projectRoot, source);
      if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
        throw new Error('upload path must stay inside the project root.');
      }
      if (!existsSync(source)) throw new Error(`upload fixture not found: ${relativePath}`);
      const locator = command.test_id
        ? page.getByTestId(command.test_id).locator('input[type="file"]').first()
        : command.selector
          ? page.locator(command.selector)
          : null;
      if (!locator) throw new Error('upload requires test_id or selector.');
      await locator.setInputFiles(source);
      return { type: 'uploaded', path: relativePath.split(path.sep).join('/'), ...safeLocation(page.url()) };
    }
    case 'screenshot': {
      const requestedPath = command.path ?? 'bdd-scan.png';
      const destination = path.resolve(config.options.projectRoot, requestedPath);
      const relativePath = path.relative(config.options.projectRoot, destination);
      if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
        throw new Error('screenshot path must stay inside the project root.');
      }
      await mkdir(path.dirname(destination), { recursive: true });
      await page.screenshot({ path: destination, fullPage: true });
      return { type: 'screenshot', path: relativePath.split(path.sep).join('/') };
    }
    case 'quit':
      return { type: 'closed' };
    default:
      throw new Error('Supported ops: status, snapshot, scan, goto, click, fill, wait, upload, screenshot, quit.');
  }
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  const config = await loadConfig(options);
  if (options.checkConfig) {
    console.log(JSON.stringify(configOutput(config), null, 2));
    return;
  }

  const selectorsApi = selectors;
  selectorsApi.setTestIdAttribute(config.testIdAttribute);
  const browser = await chromium.launch({ headless: !options.headed });
  const context = await browser.newContext({ baseURL: config.baseUrl.href, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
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
  const allowedNavigationOrigins = new Set([config.baseUrl.origin, ...config.authAllowedOrigins]);
  await page.route('**/*', async route => {
    const request = route.request();
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      try {
        if (!allowedNavigationOrigins.has(new URL(request.url()).origin)) {
          traceAuth(options, 'external_navigation_blocked', safeLocation(request.url()));
          await route.abort();
          return;
        }
      } catch {
        await route.abort();
        return;
      }
    }
    await route.continue();
  });

  try {
    const authMethod = await authenticate(config, page);
    const visibleMarkers = [];
    for (const testId of config.authMarkerIds) {
      if (await isVisible(page.getByTestId(testId))) visibleMarkers.push(testId);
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
      let command;
      try {
        command = JSON.parse(line);
        const additionalSecrets = command.op === 'fill' ? [command.value] : [];
        for (const secret of additionalSecrets.filter(Boolean)) knownSecrets.add(secret);
        const commandEvent = {
          type: 'command_started',
          at: new Date().toISOString(),
          op: command.op,
          current: safeLocation(page.url()),
        };
        if (command.op === 'goto' && typeof command.path === 'string') {
          commandEvent.destination = safeLocation(new URL(command.path, page.url()).href);
        } else if (command.test_id) {
          commandEvent.target_type = 'test_id';
          commandEvent.target = command.test_id;
        } else if (command.selector) {
          commandEvent.target_type = 'selector';
        } else if (command.op === 'click' && command.text) {
          commandEvent.target_type = 'text';
        }
        emit(commandEvent, additionalSecrets);
        const result = await runCommand(command, page, config);
        emit(result, additionalSecrets);
        if (command.op === 'quit') break;
      } catch (error) {
        emit({ type: 'error', message: redactMessage(error, command?.op === 'fill' ? [command.value] : []) });
      }
    }
    input.close();
  } finally {
    await context.close();
    await browser.close();
  }
}

main().catch(error => {
  emit({ type: 'fatal', message: redactMessage(error) });
  process.exitCode = 1;
});