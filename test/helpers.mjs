// Shared test helpers: scratch folders and git repos inside the throwaway test home.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const HOME = process.env.CT_TEST_HOME;
export const REPO = process.env.CT_REPO;

let n = 0;
// a new empty folder under the test home (not under os.tmpdir(): Temp paths are hidden as projects)
export function scratch(name = 'dir') {
  const d = path.join(HOME, 'work', `${name}-${process.pid}-${++n}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

export function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function write(root, files) {
  for (const [p, text] of Object.entries(files)) {
    const abs = path.join(root, p);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
}

// a git repo with one commit holding `files`, on branch main
export function repo(files = { 'README.md': 'hello\n' }, name = 'repo') {
  const d = scratch(name);
  git(d, 'init', '-q', '-b', 'main');
  write(d, files);
  git(d, 'add', '-A');
  git(d, 'commit', '-q', '-m', 'init');
  return d;
}

export function commit(root, files, msg = 'change') {
  write(root, files);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', msg);
  return git(root, 'rev-parse', 'HEAD');
}

export const read = (root, p) => fs.readFileSync(path.join(root, p), 'utf8');
