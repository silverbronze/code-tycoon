// Back buttons return to the page the user came from (web/src/nav.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { markEntry, firstEntry, cameFromApp, goBack, keepSearch, takeSearch } = await import('../web/src/nav.ts');

// a history stand-in: a stack of entries, each with its own state
function fakeHistory() {
  const entries = [{ state: null }];
  let i = 0;
  return {
    get state() { return entries[i].state; },
    replaceState(s) { entries[i].state = s; },
    push() { entries.splice(i + 1); entries.push({ state: null }); i++; },
    back() { if (i > 0) i--; },
    get index() { return i; },
  };
}
const click = () => ({ prevented: false, preventDefault() { this.prevented = true; } });

// regression: "Open the session" from the overview, then ← on the chat page, landed on the city
test('back from a page reached inside the app goes back in history', () => {
  const hist = fakeHistory();           // the overview, opened directly
  hist.push(); markEntry(hist);          // hashchange → the chat page
  const ev = click();
  goBack(ev, hist);
  assert.equal(ev.prevented, true);
  assert.equal(hist.index, 0);           // back on the overview, not the city
});

test('a page opened directly falls back to its link', () => {
  const hist = fakeHistory();           // the chat page, opened from a pasted link
  assert.equal(cameFromApp(hist), false);
  const ev = click();
  goBack(ev, hist);
  assert.equal(ev.prevented, false);     // the href (the project) takes over
  assert.equal(hist.index, 0);
});

test('the mark keeps whatever state the entry already had', () => {
  const hist = fakeHistory();
  hist.push(); hist.replaceState({ x: 1 });
  markEntry(hist);
  assert.deepEqual(hist.state, { x: 1, vzSeen: true, vzFromApp: true });
});

// regression: in a restored tab or home-screen app the mark is there but no page is behind it,
// so ← on a session did nothing at all
test('back goes to the link when history has nowhere to go', async t => {
  const was = globalThis.location;
  t.after(() => { globalThis.location = was; });
  const hist = fakeHistory(); markEntry(hist);
  globalThis.location = { href: 'http://x/#/p/a/chat/s' };
  goBack({ ...click(), currentTarget: { href: 'http://x/#/p/a' } }, hist);
  await new Promise(r => setTimeout(r, 600));
  assert.equal(globalThis.location.href, 'http://x/#/p/a');
  // and stays out of the way when back() worked
  goBack({ ...click(), currentTarget: { href: 'http://x/#/p/b' } }, hist);
  globalThis.location.href = 'http://x/#/';
  await new Promise(r => setTimeout(r, 600));
  assert.equal(globalThis.location.href, 'http://x/#/');
});

// regression: the phone's home opened on the old search results every time, not on the task box
test('a search comes back with Back from what it found, once, and with nothing else', () => {
  const h = fakeHistory();
  markEntry(h);
  keepSearch('dark mode', h);
  h.push(); markEntry(h); // the found session
  assert.equal(takeSearch(h), '', 'another page has no search');
  h.back();
  assert.equal(takeSearch(h), 'dark mode');
  assert.equal(takeSearch(h), '', 'a reload after that starts with the task box');
  assert.equal(cameFromApp(h), true, 'the mark of the entry stays');
  keepSearch('dark mode', h);
  h.push(); markEntry(h);
  h.push(); markEntry(h); // the home, opened anew
  assert.equal(takeSearch(h), '');
});

// regression: a session opened directly (a link, the page the app reopened on), then another page,
// then Back to the session: hashchange marked the session's entry as reached from inside the app,
// and its ← called history.back() out of the app (the user: "it closes the whole screen")
test('going back onto the first page does not make its back leave the app', () => {
  const h = fakeHistory();
  firstEntry(h);                        // the session, opened directly
  h.push(); markEntry(h);               // another page
  h.back(); markEntry(h);               // Back: hashchange onto the session again
  assert.equal(cameFromApp(h), false);
  const ev = click();
  goBack(ev, h);
  assert.equal(ev.prevented, false, 'its link (the project) takes over');
  assert.equal(h.index, 0);
  h.push(); markEntry(h);               // a page reached from it still goes back
  assert.equal(cameFromApp(h), true);
  h.back(); h.push(); markEntry(h);     // and the entry after going back and on again
  assert.equal(cameFromApp(h), true);
});
