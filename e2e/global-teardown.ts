import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Removes the accounts the onboarding test signs up ("E2E Tailors …", e2e-…@example.test), with everything in
 * their workspaces. Their stored files are left to the hourly housekeeping, which deletes objects no file row
 * knows about after a day. Uses the local Postgres container, as the other dev scripts do.
 */
export default function globalTeardown(): void {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  try {
    execFileSync(
      'bash',
      [
        join(root, 'scripts/psql.sh'),
        '-q',
        '-c',
        `BEGIN;
         DELETE FROM workspaces WHERE name LIKE 'E2E Tailors %' AND NOT is_sample;
         DELETE FROM users WHERE email LIKE 'e2e-%@example.test';
         COMMIT;`,
      ],
      { stdio: 'ignore' },
    );
  } catch {
    // No local database container (e.g. E2E_BASE points elsewhere): nothing to clean up here.
  }
}
