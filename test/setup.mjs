// Loaded before every test file (scripts/test.mjs passes it with --import).
import path from 'node:path';
import { register } from 'node:module';
import { randomUUID } from 'node:crypto';

if (!process.env.CT_TEST_HOME) {
  console.error('Run tests with `npm test` (scripts/test.mjs): it sets up the throwaway home they need.');
  process.exit(1);
}
// one database per test process, inside the throwaway home
// regression: named by pid alone, a test file got the database an earlier one had left (Windows
// reuses process ids within a run) and trends.test.mjs counted that file's rows too
process.env.CODETYCOON_DB = path.join(process.env.CT_TEST_HOME, `test-${process.pid}-${randomUUID().slice(0, 8)}.db`);

// web/src imports its neighbours without an extension ('./util'); Vite fills in .ts, this does the same
register(new URL('./ts-hooks.mjs', import.meta.url));
