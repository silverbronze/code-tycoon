// The pickers of a prompt box as icons, on a phone (the user, 2026-12-19): the model by the logo
// of the company that makes it, the permissions mode by a shield, where the next prompt goes by
// its own sign. Pure: SVG markup only; the words stay in the button for wider screens, its
// tooltip and screen readers (pickicons.css shows one or the other).

const svg = (body: string, o = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"') =>
  `<svg viewBox="0 0 24 24" width="20" height="20" ${o} aria-hidden="true">${body}</svg>`;

// a shield, with a sign inside per mode
const SHIELD = '<path d="M12 2.8 4.5 5.6v5.6c0 4.6 3.1 8.6 7.5 10 4.4-1.4 7.5-5.4 7.5-10V5.6Z"/>';
export const PERM_ICON: Record<string, string> = {
  manual: svg(SHIELD + '<circle cx="12" cy="10.5" r="1.9"/><path d="M12 12.4v3.4"/>'),         // a keyhole: it asks
  ask: svg(SHIELD + '<path d="m8.8 15.2.5-2.2 4.6-4.6 1.7 1.7-4.6 4.6Z"/>'),                    // a pencil: edits go
  plan: svg(SHIELD + '<path d="M9 9.5h6M9 12.5h6M9 15.5h3.5"/>'),                              // a list: plans first
  auto: svg(SHIELD + '<path d="M12 6.8v11.6" /><path d="M12 6.8 6.6 8.8v2.4c0 3 1.8 5.7 5.4 7.2Z" fill="currentColor" stroke="none"/>'), // half filled: it judges
  full: svg(SHIELD + '<path d="M5 19 19 5"/>'),                                                 // struck through: no checks
};

// where the next prompt goes (nextmode.ts)
export const NEXT_ICON: Record<string, string> = {
  auto: svg('<path d="M12 21.5v-8M12 13.5 4.5 6M12 13.5 19.5 6"/><path d="M4.5 11.5V6H10M19.5 11.5V6H14"/>', 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'), // a way that forks: it picks which
  continue: svg('<path d="M4 6v4.5a4 4 0 0 0 4 4h11"/><path d="m15 10.5 4 4-4 4"/>'),            // on in the same one
  fresh: svg('<path d="M13.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5Z"/><path d="M13.5 3v5.5H19M12 11.5v6M9 14.5h6"/>'), // a new page
};

// the makers' marks, simplified to one colour (currentColor)
const FILL = 'fill="currentColor"';
export const MAKER_ICON: Record<string, string> = {
  // Claude's own mark (its burst of rays), not Anthropic's A: the user knows the model by it (2026-12-19)
  claude: svg('<path d="M11.69 13.52L20.86 14.61A0.8 0.8 0 0 0 21.18 13.04L12.31 10.48ZM10.97 13.16L17.32 17.76A0.8 0.8 0 0 0 18.38 16.56L13.03 10.84ZM10.53 12.49L13.98 20.41A0.8 0.8 0 0 0 15.49 19.90L13.47 11.51ZM10.48 11.69L9.75 19.09A0.8 0.8 0 0 0 11.31 19.41L13.52 12.31ZM10.84 10.97L5.44 18.22A0.8 0.8 0 0 0 6.64 19.27L13.16 13.03ZM11.51 10.53L4.16 13.79A0.8 0.8 0 0 0 4.67 15.30L12.49 13.47ZM12.31 10.48L3.93 9.55A0.8 0.8 0 0 0 3.61 11.12L11.69 13.52ZM13.03 10.84L6.83 6.37A0.8 0.8 0 0 0 5.77 7.57L10.97 13.16ZM13.47 11.51L9.83 3.02A0.8 0.8 0 0 0 8.32 3.53L10.53 12.49ZM13.52 12.31L14.33 4.51A0.8 0.8 0 0 0 12.77 4.20L10.48 11.69ZM13.16 13.03L18.29 6.08A0.8 0.8 0 0 0 17.09 5.03L10.84 10.97ZM12.49 13.47L19.65 10.28A0.8 0.8 0 0 0 19.14 8.76L11.51 10.53Z"/><circle cx="12" cy="12" r="2.6"/>', FILL),
  openai: svg([0, 60, 120, 180, 240, 300].map(a => `<rect x="9.6" y="3.2" width="4.8" height="11" rx="2.4" transform="rotate(${a} 12 12)"/>`).join(''), 'fill="none" stroke="currentColor" stroke-width="1.5"'),
  google: svg('<path d="M12 2.5c.6 5.1 4.4 8.9 9.5 9.5-5.1.6-8.9 4.4-9.5 9.5-.6-5.1-4.4-8.9-9.5-9.5 5.1-.6 8.9-4.4 9.5-9.5Z"/>', FILL),
  meta: svg('<path d="M3 15.5c0-4.5 2-8 4.4-8 3.6 0 5.6 9 9.2 9 2 0 3.4-1.8 3.4-4.6 0-2.9-1.5-4.4-3.2-4.4-3.4 0-5.6 9-9.4 9C4.6 16.5 3 16.2 3 15.5Z"/>'),
  mistral: svg('<path d="M3 4h4v4H3zM17 4h4v4h-4zM3 8h8v4H3zM13 8h8v4h-8zM3 12h18v4H3zM3 16h4v4H3zM10 16h4v4h-4zM17 16h4v4h-4z"/>', FILL),
  ollama: svg('<path d="M8 21v-4.5c-1.6-1-2.5-2.7-2.5-4.6 0-1.5.5-2.8 1.4-3.8L6.5 4c-.1-.9.9-1.4 1.5-.8l1.6 2.6a6.4 6.4 0 0 1 4.8 0L16 3.2c.6-.6 1.6-.1 1.5.8l-.4 4.1c.9 1 1.4 2.3 1.4 3.8 0 1.9-.9 3.6-2.5 4.6V21"/><circle cx="9.6" cy="11.4" r=".6" fill="currentColor"/><circle cx="14.4" cy="11.4" r=".6" fill="currentColor"/><path d="M10.8 14.2h2.4"/>'),
  openrouter: svg('<path d="M3 12h4.5c2.5 0 3.5-6 7-6H21M3 12h4.5c2.5 0 3.5 6 7 6H21"/><path d="m18 3 3 3-3 3M18 15l3 3-3 3"/>'),
  other: svg('<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9.5 2.5v3.5M14.5 2.5v3.5M9.5 18v3.5M14.5 18v3.5M2.5 9.5H6M2.5 14.5H6M18 9.5h3.5M18 14.5h3.5"/>'),
};

// Who makes a model: by its id or name first (a gateway runs anyone's), then by the CLI that runs it
export function makerOf(id: string | null | undefined, prov: string | null | undefined, label = ''): keyof typeof MAKER_ICON {
  const s = `${id || ''} ${label}`.toLowerCase();
  if (/claude|opus|sonnet|haiku|anthropic/.test(s)) return 'claude';
  if (/gemini|gemma|google/.test(s)) return 'google';
  if (/gpt|openai|codex|\bo[134](-|\b)|davinci/.test(s)) return 'openai';
  if (/(^|[^o])llama|meta/.test(s)) return 'meta'; // not the llama of ollama
  if (/mistral|mixtral|codestral|devstral/.test(s)) return 'mistral';
  if (prov === 'claude') return 'claude';
  if (prov === 'codex') return 'openai';
  if (prov === 'gemini') return 'google';
  if (prov === 'ollama') return 'ollama';
  if (prov === 'openrouter') return 'openrouter';
  return 'other';
}
