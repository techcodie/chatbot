import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** The dashboard's own logic tests: pnpm --filter @sutra/web test, which the root `pnpm test` runs after the rest. */
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
});
