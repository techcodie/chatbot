import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/api/test/**/*.test.ts'],
    environment: 'node',
    // Native addons (argon2, onnxruntime, canvas) are safest in child processes.
    pool: 'forks',
    // One file at a time: the storage and API suites share the local Postgres and MinIO, and the machine has 8 GB.
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
    env: { LOG_LEVEL: 'silent', BILLING_MODE: 'off' },
  },
});
