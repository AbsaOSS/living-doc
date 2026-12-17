import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(scriptDirectory, 'bdd-rescan-cli.mjs');

test('offline config check reads artifacts from the supplied project root', () => {
  const projectRoot = mkdtempSync(path.join(os.tmpdir(), 'living-doc-cli-'));
  const artifactsDirectory = path.join(projectRoot, 'bdd-artifacts');
  mkdirSync(artifactsDirectory);
  writeFileSync(path.join(artifactsDirectory, 'profile.yaml'), JSON.stringify({
    paths: { bdd_artifacts: 'bdd-artifacts' },
    test_id_attribute: 'data-testid',
  }));
  writeFileSync(path.join(artifactsDirectory, 'seed.yaml'), JSON.stringify({
    app: {
      base_url: 'https://app.example.test',
      auth_entry_path: '/auth/dashboard',
      auth_allowed_origins: ['https://identity.example.test'],
    },
    credentials_source: 'env:BDD_CREDENTIALS_FILE',
    test_id_attribute: 'data-testid',
    business_domains: [
      { name: 'Authentication', route_prefix: '/login', feature_id: 'FEAT-001' },
    ],
  }));
  writeFileSync(path.join(artifactsDirectory, 'manifest.json'), JSON.stringify({
    test_id_attribute: 'data-testid',
    routes: [
      {
        url: '/login',
        scan_status: 'scanned',
        elements: [
          { test_id: 'input-username', tag: 'input' },
          { test_id: 'input-password', tag: 'input' },
          { test_id: 'btn-login', tag: 'button' },
        ],
      },
      { url: '/auth/dashboard', scan_status: 'not_scanned', elements: [] },
    ],
  }));

  try {
    const result = spawnSync(process.execPath, [
      cliPath,
      '--check-config',
      '--project-root', projectRoot,
      '--profile', 'bdd-artifacts/profile.yaml',
    ], {
      cwd: projectRoot,
      encoding: 'utf8',
      env: { ...process.env, BDD_CREDENTIALS_FILE: path.join(artifactsDirectory, '.env.playwright') },
    });

    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    const config = JSON.parse(result.stdout);
    assert.equal(config.valid, true);
    assert.equal(config.login_route, '/login');
    assert.equal(config.credentials_source_type, 'environment-file-path');
    assert.equal(config.credentials_source_variable, 'BDD_CREDENTIALS_FILE');
    assert.deepEqual(config.login_test_ids, ['input-username', 'input-password', 'btn-login']);
    assert.deepEqual(config.dashboard_auth_markers, ['user-menu-button']);
    assert.deepEqual(config.auth_allowed_origins, ['https://identity.example.test']);
  } finally {
    rmSync(projectRoot, { recursive: true, force: true });
  }
});