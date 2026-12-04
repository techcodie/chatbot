import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** The dashboard's own logic tests (pnpm exec vitest run --root apps/web). */
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
});
