// Small black-and-white charts for the Analytics page, as SVG markup (pure: tested in test/).
// One ink, no colour keys: the bar's height is the number, a hover shows it exactly. Red marks
// only what needs attention (passed in as `alarm`).

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export type Bars = {
  values: number[];
  labels: string[];        // one per bar, shown in the hover
  tip?: (v: number, i: number) => string;
  alarm?: (v: number, i: number) => boolean;
  w?: number; h?: number;
};

// Vertical bars, evenly spaced, scaled to the largest value; an all-zero series draws a baseline only.
export function barsSvg({ values, labels, tip, alarm, w = 720, h = 140 }: Bars) {
  const n = values.length, top = Math.max(0, ...values);
  const plot = h;
  const slot = n ? w / n : w, bw = Math.max(1, slot * 0.72);
  const bars = values.map((v, i) => {
    const bh = top > 0 ? Math.max(v > 0 ? 1.5 : 0, (v / top) * (plot - 4)) : 0;
    const x = i * slot + (slot - bw) / 2, y = plot - bh;
    const t = `${labels[i] ?? ''}: ${tip ? tip(v, i) : String(v)}`;
    // a full-height transparent hit area, so short bars are easy to hover
    return `<g><title>${esc(t)}</title><rect x="${x.toFixed(1)}" y="0" width="${slot.toFixed(1)}" height="${plot}" fill="transparent"/>` +
      `<rect class="${alarm?.(v, i) ? 'ch-bar alarm' : 'ch-bar'}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5"/></g>`;
  }).join('');
  return `<svg class="ch" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img"><line class="ch-base" x1="0" x2="${w}" y1="${plot - 0.5}" y2="${plot - 0.5}"/>${bars}</svg>`;
}

// Labels under the bars, as HTML (text in a stretched SVG gets stretched too): where each sits,
// in percent of the width, centred under its bar.
export function tickPos(ticks: (string | null)[]) {
  const n = ticks.length;
  return ticks.map((t, i) => t == null ? null : { text: t, left: ((i + 0.5) / n) * 100 }).filter((x): x is { text: string; left: number } => !!x);
}

// Tick labels for a run of days (YYYY-MM-DD): every `every`-th day, counted back from the last.
export function dayTicks(days: string[], every = 7): (string | null)[] {
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return days.map((d, i) => {
    const [, m, dd] = d.split('-').map(Number);
    const fromEnd = days.length - 1 - i;
    return fromEnd % every === 0 ? `${M[m - 1]} ${dd}` : null;
  });
}

// Shares of a whole (a token mix), each as a percent that adds up to 100 (largest remainder).
export function shares(values: number[]): number[] {
  const sum = values.reduce((a, b) => a + b, 0);
  if (!sum) return values.map(() => 0);
  const raw = values.map(v => (v / sum) * 100), out = raw.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { out[i]++; left--; } });
  return out;
}

// "1.2k", "3.4M", "5.6B": token counts at a glance
export function compact(n: number) {
  const a = Math.abs(n);
  return a >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : a >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : a >= 1e4 ? Math.round(n / 1e3) + 'k' : a >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n));
}

// minutes as "45 min" / "2.5 h"
export function mins(m: number | null) {
  if (m == null) return '–';
  return m < 1 ? '<1 min' : m < 60 ? `${Math.round(m)} min` : `${(m / 60).toFixed(m < 600 ? 1 : 0)} h`;
}
