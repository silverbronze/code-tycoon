// The regex detectors that read a project's files: roles (districts), traits, entry points.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { styleOf, nameRole, folderRole, roleResolver, STYLES } from '../server/roles.mjs';
import { fileRoute, endpoints } from '../server/traits.mjs';
import { entriesOf } from '../server/entries.mjs';
import { scratch, write } from './helpers.mjs';

test('nameRole and folderRole read roles from names', () => {
  assert.equal(nameRole('src/auth/login.ts'), 'security');
  assert.equal(nameRole('db/schema.sql'), 'database');
  assert.equal(nameRole('src/cart.test.ts'), 'qa');
  assert.equal(nameRole('logo.svg'), 'brand');
  assert.equal(nameRole('src/thing.ts'), null);
  assert.equal(folderRole('server/migrations/*', []), 'database');
  assert.equal(folderRole('misc', ['misc/a.md', 'misc/b.md', 'misc/c.ts']), 'docs', 'most files vote');
  assert.equal(folderRole('misc', ['misc/a.ts', 'misc/b.ts']), 'workspace');
});

test('roleResolver: a strong file name pulls a file out of its folder district', () => {
  const R = roleResolver(null);
  assert.equal(R.file('web/components', 'web/components/Button.tsx', ['web/components/Button.tsx']), 'storefront');
  assert.equal(R.file('web/components', 'web/components/auth.ts', ['web/components/auth.ts']), 'security');
  const saved = { districts: [{ id: 'storefront' }, { id: 'billing' }], modules: { 'web': { d: 'storefront', x: { 'web/pay.ts': 'billing' }, seen: ['web/pay.ts'] } } };
  const S = roleResolver(saved);
  assert.equal(S.file('web', 'web/pay.ts', []), 'billing', 'the summarizer\'s pick wins');
  assert.equal(S.file('web', 'web/home.ts', []), 'storefront');
  assert.equal(S.file('web', 'web/x.ts', []), 'storefront');
});

test('styleOf: every district gets a known look, the same one every time', () => {
  const ids = new Set(STYLES.map(s => s.id));
  assert.equal(styleOf({ id: 'database' }), 'vault');
  assert.equal(styleOf({ id: 'x', style: 'port' }), 'port');
  assert.equal(styleOf({ id: 'ml-models', name: 'Models', desc: 'training jobs' }), 'campus', 'the name decides before the description');
  const odd = { id: 'zzqx' };
  assert.ok(ids.has(styleOf(odd)));
  assert.equal(styleOf(odd), styleOf({ id: 'zzqx' }));
});

test('fileRoute and endpoints read framework routes', () => {
  assert.equal(fileRoute('app/(shop)/products/[id]/page.tsx'), '/products/[id]');
  assert.equal(fileRoute('pages/index.tsx'), '/');
  assert.equal(fileRoute('pages/_app.tsx'), null);
  assert.equal(fileRoute('app/layout.tsx'), null);
  assert.deepEqual(endpoints("app.get('/api/x', h); router.post(\"/y\", h)", 'a.js'), ['GET /api/x', 'POST /y']);
  assert.deepEqual(endpoints('export async function GET() {}', 'app/api/users/route.ts'), ['GET /api/users']);
  // regression: a Flask/FastAPI decorator was also matched as app.get(...) and listed twice
  assert.deepEqual(endpoints('@app.get("/items")', 'main.py'), ['GET /items']);
});

test('entriesOf finds routes, CLIs, hooks and schedules, one entry per kind and module', () => {
  const root = scratch('entries');
  write(root, {
    'server/index.mjs': [
      "import http from 'node:http';",
      "const server = http.createServer((req, res) => {",
      "  const parts = new URL(req.url, 'http://x').pathname.split('/').filter(Boolean);",
      "  if (pathname === '/hook') return hook(req, res);",
      "});",
      "server.listen(4400);",
      "setInterval(sweep, 5 * 60e3);",
    ].join('\n'),
    'server/cli.mjs': "#!/usr/bin/env node\nconst cmd = process.argv[2];\nif (cmd === 'index') run();\nif (cmd === 'audit') audit();\n",
    // regression: a pattern written in a comment never counts
    'server/notes.mjs': "// app.get('/not-a-route', h)\nexport const x = 1;\n",
    'web/page.tsx': "export default function Page() { return null }\n",
    'package.json': JSON.stringify({ name: 'demo', bin: { demo: 'server/cli.mjs' } }),
  });
  const inv = ['server/index.mjs', 'server/cli.mjs', 'server/notes.mjs', 'web/page.tsx', 'package.json']
    .map(p => ({ p, kind: p.endsWith('.json') ? 'config' : 'code', size: 100 }));
  const mod = p => p.startsWith('server/') ? 0 : p.startsWith('web/') ? 1 : undefined;
  const e = entriesOf(root, inv, mod);
  const of = kind => e.filter(x => x.kind === kind).flatMap(x => x.items);
  assert.ok(of('hook').some(r => /\/hook$/.test(r)), 'a route whose path says hook is a hook: ' + JSON.stringify(of('hook')));
  assert.ok(!of('http').some(r => r.includes('not-a-route')), 'comment lines are stripped');
  assert.deepEqual(of('cli').sort(), ['demo audit', 'demo index'], 'commands carry the bin name');
  assert.ok(of('schedule').some(s => /every 5 min/.test(s)));
  assert.ok(e.every(x => x.m === 0 || x.m === 1));
});
