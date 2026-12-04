import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests. They run against the app started with `pnpm sutra up` (or `pnpm sutra dev`):
 * web on :4800, API on :4801, demo shop on :4802. e2e/global-setup.ts checks they are up.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  use: {
    baseURL: process.env.E2E_BASE ?? 'http://localhost:4800',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
