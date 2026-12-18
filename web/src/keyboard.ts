// Phones: when the keyboard opens, iOS keeps the layout the same height and scrolls the whole
// page up under it (the header goes off screen, the page jumps). Size the page to what is
// visible instead, so the prompt box sits right above the keyboard and nothing else moves.
export function fitKeyboard(root: HTMLElement) {
  const vv = window.visualViewport;
  if (!vv || !matchMedia('(pointer: coarse)').matches) return () => {};
  const fit = () => {
    const kb = innerHeight - vv.height > 80; // a keyboard, not just the address bar
    root.style.height = kb ? vv.height + 'px' : '';
    root.style.bottom = kb ? 'auto' : '';
    root.style.transform = kb && vv.offsetTop ? `translateY(${vv.offsetTop}px)` : '';
    // iOS can leave the page scrolled when the keyboard closes, with the header and Back off screen
    if (!kb && scrollY) scrollTo(0, 0);
  };
  vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
  return () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); };
}

// Marks the page while a phone's keyboard is open (`html.kb-open`). iOS 26 floats its own
// "hide the keyboard" button over the page's bottom right corner, right where a message box's
// send button stands, so the box keeps that corner clear while it is open (taskpage.css).
// Chrome on Android resizes the whole page with the keyboard (interactive-widget), so the
// visible height is compared with the tallest one seen, not with innerHeight.
export function watchKeyboard() {
  const vv = window.visualViewport;
  if (!vv || !matchMedia('(pointer: coarse)').matches) return;
  let tall = 0, wide = innerWidth;
  const fit = () => {
    if (innerWidth !== wide) { wide = innerWidth; tall = 0; } // turned: start again
    tall = Math.max(tall, innerHeight, vv.height);
    document.documentElement.classList.toggle('kb-open', tall - vv.height > 150);
  };
  vv.addEventListener('resize', fit); addEventListener('resize', fit); fit();
}
