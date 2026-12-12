// Loaded before every test file (scripts/test.mjs passes it with --import).
import path from 'node:path';
import { register } from 'node:module';

if (!process.env.CT_TEST_HOME) {
  console.error('Run tests with `npm test` (scripts/test.mjs): it sets up the throwaway home they need.');
  process.exit(1);
}
// one database per test process, inside the throwaway home
process.env.CODETYCOON_DB = path.join(process.env.CT_TEST_HOME, `test-${process.pid}.db`);

// web/src imports its neighbours without an extension ('./util'); Vite fills in .ts, this does the same
register(new URL('./ts-hooks.mjs', import.meta.url));
