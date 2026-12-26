// A project's addresses (pure: tested in test/). The project page itself is plain on every
// screen (phone.ts PhoneProject): the task box and what runs. Its city and maps are a page of
// their own, reached from Analytics.
//   #/p/<pid>              the project page
//   #/p/<pid>/city         its city and maps (desktop; a phone shows the project page)
//   #/p/<pid>/s/<sid>      the city, following one session
//   #/p/<pid>/chat/<sid>   one session as a conversation
export type ProjectRoute = { pid: string; sid: string | null; page: 'project' | 'city' | 'chat' };

export function projectRoute(hash: string): ProjectRoute | null {
  const m = /^#\/p\/([^/]+)(?:\/(city)\/?|\/(s|chat)\/(.+))?$/.exec(hash);
  if (!m) return null;
  let pid: string, sid: string | null;
  try { pid = decodeURIComponent(m[1]); sid = m[4] ? decodeURIComponent(m[4]) : null; } catch { return null; }
  return { pid, sid, page: m[3] === 'chat' ? 'chat' : m[2] || m[3] === 's' ? 'city' : 'project' };
}

export const projectHash = (pid: string) => '#/p/' + encodeURIComponent(pid);
// one session as a conversation
export const chatHash = (pid: string, sid: string) => '#/p/' + encodeURIComponent(pid) + '/chat/' + encodeURIComponent(sid);
// one board task, in a page of its own
export const taskHash = (id: string) => '#/task/' + encodeURIComponent(id);
export function taskRoute(hash: string): string | null {
  const m = /^#\/task\/([^/]+)\/?$/.exec(hash);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}
// a file a session wrote or named (docpage.ts)
export const docHash = (sid: string, path: string) => '#/doc/' + encodeURIComponent(sid) + '/' + encodeURIComponent(path);
export function docRoute(hash: string): { sid: string; path: string } | null {
  const m = /^#\/doc\/([^/]+)\/([^/]+)$/.exec(hash);
  if (!m) return null;
  try { return { sid: decodeURIComponent(m[1]), path: decodeURIComponent(m[2]) }; } catch { return null; }
}
export const cityHash = (pid: string, sid?: string | null) => projectHash(pid) + (sid ? '/s/' + encodeURIComponent(sid) : '/city');
// a terminal on the PC (termpage.ts): #/term opens a new one in the home folder, #/term/<id> an open one
export const termHash = (id: string) => '#/term/' + encodeURIComponent(id);
export function termRoute(hash: string): string | null {
  const m = /^#\/term(?:\/([^/]+))?\/?$/.exec(hash);
  if (!m) return null;
  try { return m[1] ? decodeURIComponent(m[1]) : 'new'; } catch { return null; }
}
// a page that only opens on the PC, seen from another device (pcpage.ts)
export const pcHash = (url: string) => '#/pc/' + encodeURIComponent(url);
export function pcPageRoute(hash: string): string | null {
  const m = /^#\/pc\/([^/]+)$/.exec(hash);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}
// every finished task and session, with the search over all of them (historypage.ts)
export const historyHash = '#/history';
export const historyRoute = (hash: string) => /^#\/history\/?$/.test(hash);
// tasks that start by themselves (routinespage.ts)
export const routinesHash = '#/routines';
export const routinesRoute = (hash: string) => /^#\/routines\/?$/.test(hash);
// the search over every session as a page (findpage.ts): only where no sidebar or home holds it
export const searchHash = '#/search';
export const searchRoute = (hash: string) => /^#\/search\/?$/.test(hash);
