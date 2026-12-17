import { defineConfig } from '@playwright/test';
import { defineBddConfig } from 'playwright-bdd';
import { config as loadEnv } from 'dotenv';

// The test user, as for the scan: TEST_USERID and TEST_PASSWORD.
loadEnv({ path: '.env.playwright', quiet: true });

const testDir = defineBddConfig({
  features: 'e2e/features/**/*.feature',
  steps: 'e2e/steps/**/*.ts',
});

export default defineConfig({
  testDir,
  use: {
    baseURL: 'http://127.0.0.1:7317',
    testIdAttribute: 'data-testid',
  },
});
