import './env.mjs';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export const HOME = os.homedir();
export const CLAUDE_DIR = path.join(HOME, '.claude');
export const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');
const envList = name => (process.env[name] || '').split(path.delimiter).map(s => s.trim()).filter(Boolean).map(s => path.resolve(s));
const sameKey = p => process.platform === 'win32' ? p.toLowerCase() : p;

// Every Claude Code config folder on this machine. Running several subscriptions side by side
// usually means one folder each (CLAUDE_CONFIG_DIR=~/.claude-work), and each keeps its own
// transcripts, settings and login. Found: ~/.claude, CLAUDE_CONFIG_DIR, ~/.claude-<name> /
// ~/.claude_<name> that hold a projects folder or a .claude.json, and CODETYCOON_CLAUDE_DIRS
// (separated like PATH). Read at startup: a folder made later counts after a restart.
// accountFile: where Claude Code keeps that folder's login (oauthAccount); for ~/.claude
// it sits next to the folder, as ~/.claude.json.
function claudeDirs() {
  const seen = new Map();
  const add = d => { if (d && !seen.has(sameKey(d))) seen.set(sameKey(d), d); };
  add(CLAUDE_DIR);
  if (process.env.CLAUDE_CONFIG_DIR) add(path.resolve(process.env.CLAUDE_CONFIG_DIR));
  for (const d of envList('CODETYCOON_CLAUDE_DIRS')) add(d);
  try {
    for (const e of fs.readdirSync(HOME, { withFileTypes: true })) {
      if (!e.isDirectory() || !/^\.claude[-_]./i.test(e.name)) continue;
      const d = path.join(HOME, e.name);
      if (fs.existsSync(path.join(d, 'projects')) || fs.existsSync(path.join(d, '.claude.json'))) add(d);
    }
  } catch {}
  return [...seen.values()].map(dir => {
    const own = path.join(dir, '.claude.json');
    const isDefault = sameKey(dir) === sameKey(CLAUDE_DIR);
    return { dir, projects: path.join(dir, 'projects'), isDefault,
      label: isDefault ? '.claude' : path.basename(dir),
      accountFile: isDefault && !fs.existsSync(own) ? path.join(HOME, '.claude.json') : own };
  });
}
export const CLAUDE_DIRS = claudeDirs();
export const CLAUDE_PROJECT_DIRS = CLAUDE_DIRS.map(c => c.projects);
// The Claude config folder a transcript file lives in, or null (Codex, Gemini, copied-in folders).
export function claudeDirOf(file) {
  const k = sameKey(path.resolve(file));
  return CLAUDE_DIRS.find(c => k.startsWith(sameKey(c.projects) + path.sep)) || null;
}
// More folders laid out like ~/.claude/projects (<slug>/<session>.jsonl), e.g. transcripts
// copied in from another machine; CODETYCOON_TRANSCRIPT_DIRS, separated like PATH
// (TRANSCRIPT_DIRS, below: it needs DATA_DIR)
// A Claude session's transcript by its id, indexed or not (an untracked project's isn't), or null
const found = new Map();
export function findTranscript(sid) {
  if (!/^[\w-]+$/.test(String(sid || ''))) return null;
  const was = found.get(sid);
  if (was && fs.existsSync(was)) return was;
  for (const base of TRANSCRIPT_DIRS) {
    let dirs; try { dirs = fs.readdirSync(base); } catch { continue; }
    for (const d of dirs) {
      const f = path.join(base, d, sid + '.jsonl');
      if (fs.existsSync(f)) { found.set(sid, f); return f; }
    }
  }
  return null;
}
// The agents of one Claude session (<session>/subagents): its subagents, and those of its
// workflows one level deeper (workflows/wf_<id>/agent-<id>.jsonl).
export function agentFiles(sub) {
  const list = d => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  const out = list(sub).filter(e => e.isFile() && e.name.endsWith('.jsonl')).map(e => path.join(sub, e.name));
  for (const w of list(path.join(sub, 'workflows'))) if (w.isDirectory())
    for (const e of list(path.join(sub, 'workflows', w.name))) if (/^agent-.+\.jsonl$/.test(e.name)) out.push(path.join(sub, 'workflows', w.name, e.name));
  return out;
}
// Every transcript under these folders (laid out like ~/.claude/projects), with its size and time:
// [{ base, name, dir, files: [{ file, size, mtime }] }]. With thousands of sessions this takes
// seconds, so the running server asks the scan thread for it (scan.mjs), never calls it itself.
export function transcriptFolders(bases = TRANSCRIPT_DIRS) {
  const out = [], list = d => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  for (const base of bases) for (const d of list(base)) {
    if (!d.isDirectory()) continue;
    const dir = path.join(base, d.name), files = [];
    for (const e of list(dir)) {
      if (e.isFile() && e.name.endsWith('.jsonl')) files.push(path.join(dir, e.name));
      else if (e.isDirectory()) files.push(...agentFiles(path.join(dir, e.name, 'subagents')));
    }
    out.push({ base, name: d.name, dir, files: files.map(file => {
      try { const s = fs.statSync(file); return { file, size: s.size, mtime: s.mtimeMs }; } catch { return { file, size: 0, mtime: 0 }; }
    }) });
  }
  return out;
}
// whose a Claude transcript is: { sid, agentId } (agentId null: the session itself)
export function claudeIds(f) {
  const m = /[\\/]([^\\/]+)[\\/]subagents[\\/](?:workflows[\\/][^\\/]+[\\/])?([^\\/]+)\.jsonl$/.exec(f);
  return m ? { sid: m[1], agentId: m[2].replace(/^agent-/, '') } : { sid: path.basename(f, '.jsonl'), agentId: null };
}

// the transcript folder a file sits in, and its slug (the folder under it)
export function transcriptSlug(file) {
  for (const base of TRANSCRIPT_DIRS) {
    const r = path.relative(base, file);
    if (r && !r.startsWith('..') && !path.isAbsolute(r)) return r.split(path.sep)[0];
  }
  return null;
}

// Data lived in ~/.visualizer before the rename; it is moved on the first start.
// While something still holds it open (an old server, its log), the old folder
// stays in use and the move is tried again next start.
const OLD_DIR = path.join(HOME, '.visualizer');
const NEW_DIR = path.join(HOME, '.codetycoon');
function dataDir() {
  if (fs.existsSync(NEW_DIR) || !fs.existsSync(OLD_DIR)) return NEW_DIR;
  try { fs.renameSync(OLD_DIR, NEW_DIR); return NEW_DIR; } catch { return OLD_DIR; }
}
export const DATA_DIR = dataDir();
// OpenCode's sessions, written out of its database in the same layout (opencode.mjs)
export const OPENCODE_DIR = path.join(DATA_DIR, 'opencode');
// and Antigravity CLI's, out of its logs (antigravity.mjs)
export const ANTIGRAVITY_DIR = path.join(DATA_DIR, 'antigravity');
export const TRANSCRIPT_DIRS = [...new Map([...CLAUDE_PROJECT_DIRS, ...envList('CODETYCOON_TRANSCRIPT_DIRS'), OPENCODE_DIR, ANTIGRAVITY_DIR].map(d => [sameKey(d), d])).values()];
const inside = (f, dir) => !!f && sameKey(path.resolve(f)).startsWith(sameKey(dir) + path.sep);
export const isOpencodeFile = f => inside(f, OPENCODE_DIR);
// the CLI whose session was written out in Claude Code's format: 'opencode', 'antigravity', or null
export const mirrorOf = f => isOpencodeFile(f) ? 'opencode' : inside(f, ANTIGRAVITY_DIR) ? 'antigravity' : null;
// the CLI a transcript came from, by its slug (codex.mjs, gemini.mjs, opencode.mjs, antigravity.mjs)
export const agentOfSlug = slug => /^(codex|gemini):/.exec(slug || '')?.[1] || /^(opencode|antigravity)--/.exec(slug || '')?.[1] || 'claude';
export const SUMMARIZER_CWD = path.join(DATA_DIR, 'summarizer');
export const PORT = Number(process.env.CODETYCOON_PORT || 4400);
// cwd of our own summarizer runs, under either folder name
export const OWN_DIR_RE = /[\\/]\.(codetycoon|visualizer)[\\/]/i;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(SUMMARIZER_CWD, { recursive: true });

// One canonical spelling per file. Windows hands us c:\x, C:\x, /c/x and C:/x
// for the same path, so everything is folded to forward slashes and a lowercase
// key. `norm` keeps the case for display, `key` is what we compare on.
// Folders that were renamed (moves.mjs): transcripts keep naming the old one, which is read as
// the new. Not while a real folder sits at the old path again: that is another project.
let MOVES = [];
export function setMoves(list) {
  MOVES = (list || []).filter(m => { try { return fs.lstatSync(m.from).isSymbolicLink(); } catch { return true; } })
    .map(m => ({ from: sameKey(m.from), to: m.to, slug: m.from.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase() }));
}
// the transcript folder names (lowercase) a project has from before its folder moved
export const formerSlugs = root => MOVES.filter(m => sameKey(m.to) === key(root)).map(m => m.slug);

export function norm(p) {
  if (!p || typeof p !== 'string') return null;
  let s = p.trim().replace(/^["']|["']$/g, '').replace(/\\/g, '/');
  const msys = /^\/([a-zA-Z])(\/|$)/.exec(s);
  if (msys) s = msys[1] + ':/' + s.slice(3);
  if (/^[a-zA-Z]:/.test(s)) s = s[0].toUpperCase() + s.slice(1);
  s = s.replace(/\/{2,}/g, '/');
  // a git worktree under .claude/worktrees (board tasks, `claude --worktree`) is the project itself
  s = s.replace(/\/\.claude\/worktrees\/[^/]+(?=\/|$)/i, '');
  if (s.length > 3 && s.endsWith('/')) s = s.slice(0, -1);
  if (MOVES.length) {
    const k = sameKey(s), m = MOVES.find(m => k === m.from || k.startsWith(m.from + '/'));
    if (m) s = m.to + s.slice(m.from.length);
  }
  return s;
}

export const isWin = process.platform === 'win32';
export function key(p) {
  const n = norm(p);
  return n && isWin ? n.toLowerCase() : n;
}

// Path relative to root, or null when outside it. Both arguments normalized.
export function rel(root, p) {
  const r = key(root), k = key(p);
  if (!r || !k) return null;
  if (k === r) return '';
  if (k.startsWith(r + '/')) return norm(p).slice(r.length + 1);
  return null;
}

export function projectId(cwd) { return key(cwd); }

export function baseName(p) { return p.split('/').filter(Boolean).pop() || p; }

// Claude Code's transcript folder name for a cwd.
export function slugFor(cwd) { return norm(cwd).replace(/[^a-zA-Z0-9]/g, '-'); }

const TEMPISH = [key(os.tmpdir()), key(path.join(HOME, 'AppData'))].filter(Boolean);
export function isTempPath(p) {
  const k = key(p);
  return !!k && TEMPISH.some(t => k === t || k.startsWith(t + '/'));
}

// Every Claude Code on this PC whose version can be read without running it, newest first:
//   native  the standalone build (`claude install`): ~/.local/bin/claude[.exe], its versions are
//           the file names in ~/.local/share/claude/versions; it updates itself (`claude update`)
//   vscode  the claude.exe bundled with the VS Code extension; the folder name carries the version
// A native build of the same version comes first: Code Tycoon can update that one (cliupdate.mjs).
const verOf = s => (String(s).match(/(\d+)\.(\d+)\.(\d+)/) || []).slice(1).map(Number);
export function cmpVersion(a, b) {
  const x = verOf(a), y = verOf(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}
export function claudeInstalls(home = HOME) {
  const bin = isWin ? 'claude.exe' : 'claude', found = [];
  const native = path.join(home, '.local', 'bin', bin);
  if (fs.existsSync(native)) {
    let vers = [];
    try { vers = fs.readdirSync(path.join(home, '.local', 'share', 'claude', 'versions')).filter(v => /^\d+\.\d+\.\d+$/.test(v)); } catch {}
    found.push({ kind: 'native', exe: native, version: vers.sort(cmpVersion).at(-1) || null });
  }
  const extDir = path.join(home, '.vscode', 'extensions');
  try {
    for (const d of fs.readdirSync(extDir).filter(d => d.startsWith('anthropic.claude-code-'))) {
      const exe = path.join(extDir, d, 'resources', 'native-binary', bin);
      if (fs.existsSync(exe)) found.push({ kind: 'vscode', exe, version: d.match(/\d+\.\d+\.\d+/)?.[0] || null });
    }
  } catch {}
  return found.sort((a, b) => cmpVersion(b.version || '0.0.0', a.version || '0.0.0') || (a.kind === 'native' ? -1 : 1));
}
// The claude executable every run uses: CODETYCOON_CLAUDE, else the newest install (so a VS Code
// extension left behind, or a standalone build gone stale, never holds back new models), else
// `claude` on PATH. Resolved at call time: an update changes the answer.
export function findClaudeCli() {
  if (process.env.CODETYCOON_CLAUDE) return process.env.CODETYCOON_CLAUDE;
  return claudeInstalls()[0]?.exe || 'claude';
}
