// What counts as a project, and what is only a folder some session ran in.
//
// A folder is a project when you track it, or when all of these hold:
//   - you typed at least one prompt there yourself (scripted `claude -p` / SDK runs don't count),
//   - it is not your home folder, a temp folder or one of Code Tycoon's own,
//   - it is not inside another project (a git repo around it, or a listed project folder above it),
//   - it looks like a project: a git repo or a project file (package.json, CLAUDE.md, ...).
// Everything else is a folder: still listed, under "Other folders", with the reason.
// Used by the overview, the task box's project picker and the setup audit, so all three agree.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, TRANSCRIPT_DIRS, OWN_DIR_RE, key, norm, slugFor, formerSlugs, isTempPath } from './paths.mjs';

const MARKERS = ['.git', 'package.json', 'pyproject.toml', 'requirements.txt', 'setup.py', 'Cargo.toml', 'go.mod', 'pom.xml',
  'build.gradle', 'build.gradle.kts', 'Gemfile', 'composer.json', 'deno.json', 'pubspec.yaml', 'mix.exs', 'CMakeLists.txt', 'Makefile',
  'CLAUDE.md', 'AGENTS.md', 'GEMINI.md'];
const SOLUTION = /\.(sln|csproj|fsproj|xcodeproj|xcworkspace)$/i;
const HUMAN = /"origin":\{"kind":"human"|"turnOrigin":"human"/;

const markerCache = new Map(); // key(root) -> { at, m }
// the first project file found in the folder, or null
export function markerOf(root) {
  const k = key(root), hit = markerCache.get(k);
  if (hit && Date.now() - hit.at < 60e3) return hit.m;
  let m = null;
  for (const f of MARKERS) if (fs.existsSync(path.join(root, f))) { m = f; break; }
  if (!m) try { m = fs.readdirSync(root).find(f => SOLUTION.test(f)) || null; } catch {}
  markerCache.set(k, { at: Date.now(), m });
  return m;
}

// The git repo around a folder (not the folder itself), stopping at the home folder.
function enclosingRepo(root) {
  const home = key(HOME);
  let d = path.dirname(norm(root));
  while (d && key(d) !== home && path.dirname(d) !== d) {
    if (fs.existsSync(path.join(d, '.git'))) return norm(d);
    d = path.dirname(d);
  }
  return null;
}

// Did a person type in this folder? Reads the start of its newest Claude Code transcripts; a
// folder with no Claude transcripts (Codex or Gemini only) gets the benefit of the doubt.
const humanCache = new Map(); // key(root) -> { stamp, yes }
export function typedIn(root) {
  const files = [];
  for (const base of TRANSCRIPT_DIRS) for (const slug of [slugFor(root), ...formerSlugs(root)]) {
    const dir = path.join(base, slug);
    try { for (const f of fs.readdirSync(dir)) if (f.endsWith('.jsonl')) { const p = path.join(dir, f); files.push({ p, t: fs.statSync(p).mtimeMs }); } } catch {}
  }
  if (!files.length) return true;
  files.sort((a, b) => b.t - a.t);
  const stamp = files.length + ':' + files[0].t;
  const k = key(root), hit = humanCache.get(k);
  if (hit && (hit.yes || hit.stamp === stamp)) return hit.yes;
  let yes = false;
  const buf = Buffer.alloc(128 * 1024);
  for (const { p } of files.slice(0, 12)) {
    let fd;
    try { fd = fs.openSync(p, 'r'); const n = fs.readSync(fd, buf, 0, buf.length, 0); if (HUMAN.test(buf.toString('utf8', 0, n))) { yes = true; break; } }
    catch {} finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  humanCache.set(k, { stamp, yes });
  return yes;
}

// rows: [{ root, name?, tracked?, prompts? }] -> Map(key(root) -> { kind: 'project' | 'folder', why })
// `prompts` > 0 (an indexed project with your prompts) skips the transcript read.
export function projectKinds(rows) {
  const home = key(HOME);
  const out = new Map();
  // folders that can hold another: tracked ones and those that look like projects
  const parents = rows.filter(r => r.root && (r.tracked || (fs.existsSync(r.root) && markerOf(r.root))))
    .map(r => ({ k: key(r.root), name: r.name || path.basename(norm(r.root)) }));
  for (const r of rows) {
    if (!r.root) continue;
    const k = key(r.root);
    const v = (() => {
      if (r.tracked) return { kind: 'project', why: 'You track it' };
      if (k === home) return { kind: 'folder', why: 'Your home folder' };
      if (k.length <= 3 || path.dirname(norm(r.root)) === norm(r.root)) return { kind: 'folder', why: 'A whole drive' };
      if (OWN_DIR_RE.test(r.root + '/') || /\/\.claude(\/|$)/i.test(norm(r.root))) return { kind: 'folder', why: 'Code Tycoon’s or Claude Code’s own folder' };
      if (isTempPath(r.root)) return { kind: 'folder', why: 'A temp folder' };
      if (!fs.existsSync(r.root)) return { kind: 'folder', why: 'The folder no longer exists' };
      if (!(r.prompts > 0) && !typedIn(r.root)) return { kind: 'folder', why: 'Only scripted sessions (claude -p, SDK), no prompt you typed' };
      const parent = parents.find(p => p.k !== k && k.startsWith(p.k + '/'));
      if (parent) return { kind: 'folder', why: `Inside ${parent.name}` };
      const repo = enclosingRepo(r.root);
      if (repo) return { kind: 'folder', why: `Inside the git repo ${path.basename(repo)}` };
      const m = markerOf(r.root);
      if (!m) return { kind: 'folder', why: 'No git repo or project file (package.json, CLAUDE.md, …)' };
      return { kind: 'project', why: m === '.git' ? 'A git repo' : `Has ${m}` };
    })();
    out.set(k, v);
  }
  return out;
}
