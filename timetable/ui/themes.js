// Artwork, palettes, geometry and SVG functions copied from mockup-themes.html.
const DAY = 1440, C = 240, R = 188, RING = 232, HUB = 46, STEP = 10;
const CHAR_VB = '-38 -62 556 576';
const rad = (d) => d * Math.PI / 180;
const fx = (n) => Math.round(n * 10) / 10;
const P = (r, deg) => [fx(C + r * Math.sin(rad(deg))), fx(C - r * Math.cos(rad(deg)))];
const degOf = (m) => m / DAY * 360;
const PM = (r, m) => P(r, degOf(m));
const mod = (v) => ((v % DAY) + DAY) % DAY;
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const hhmm = (m) => { const v = mod(m); return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`; };
const endText = (e) => (e === 0 ? '24:00' : hhmm(e));
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const len = (it) => mod(it.e - it.s) || DAY;
const dur = (m) => { const h = Math.floor(m / 60), r = m % 60; return h && r ? `${h} h ${r} min` : h ? `${h} h` : `${r} min`; };
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const hash = (s) => { let h = 0; for (const ch of s) h = (h * 31 + ch.codePointAt(0)) >>> 0; return h; };
function lum(hex) { const n = parseInt(hex.slice(1), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000; }
function mix(a, b, w) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  return '#' + [16, 8, 0].map((s) => Math.round(((pa >> s) & 255) * w + ((pb >> s) & 255) * (1 - w)).toString(16).padStart(2, '0')).join('');
}

// ---------- 작은 그림(스티커) ----------
const stk = (svg, x, y, s = 1, r = 0) => `<g transform="translate(${x} ${y}) rotate(${r}) scale(${Array.isArray(s) ? s.join(' ') : s})">${svg}</g>`;
const SH = {
  heart: (c) => `<path d="M0 7 C-10 0 -13 -7 -7.5 -10.5 C-4 -12.5 -1.2 -11 0 -8.6 C1.2 -11 4 -12.5 7.5 -10.5 C13 -7 10 0 0 7Z" fill="${c}"/>`,
  star: (c) => `<path d="M0 -12 L3.5 -4 L12 -3.7 L5.4 1.8 L7.6 10 L0 5.4 L-7.6 10 L-5.4 1.8 L-12 -3.7 L-3.5 -4Z" fill="${c}"/>`,
  sparkle: (c) => `<path d="M0 -12 C1.4 -3.4 3.4 -1.4 12 0 C3.4 1.4 1.4 3.4 0 12 C-1.4 3.4 -3.4 1.4 -12 0 C-3.4 -1.4 -1.4 -3.4 0 -12Z" fill="${c}"/>`,
  paw: (c) => `<ellipse cx="0" cy="3.5" rx="6.8" ry="5.6" fill="${c}"/><ellipse cx="-7" cy="-4" rx="2.6" ry="3.1" fill="${c}"/><ellipse cx="-2.4" cy="-8" rx="2.6" ry="3.1" fill="${c}"/><ellipse cx="2.4" cy="-8" rx="2.6" ry="3.1" fill="${c}"/><ellipse cx="7" cy="-4" rx="2.6" ry="3.1" fill="${c}"/>`,
  fish: (c) => `<path d="M-11 0 C-6 -7 3 -7 6 -1.5 L12 -6.5 L11 0 L12 6.5 L6 1.5 C3 7 -6 7 -11 0Z" fill="${c}"/><circle cx="-5.5" cy="-1.2" r="1.4" fill="#fff"/>`,
  yarn: (c, l) => `<path d="M8 6 Q15 10 12 16" stroke="${c}" stroke-width="1.8" fill="none" stroke-linecap="round"/><circle r="10" fill="${c}"/><path d="M-8.5 -4.5 Q0 -9.5 9 -3.5 M-9.8 1.5 Q0 -4 9.6 2.5 M-7 7 Q1 2 7.5 7.2" stroke="${l}" stroke-width="1.6" fill="none" stroke-linecap="round"/>`,
  carrot: () => `<path d="M0 -6 L-4 -12 M0 -6 L0 -13.5 M0 -6 L4 -12" stroke="#5fb85f" stroke-width="2.4" stroke-linecap="round"/><path d="M-4.6 -5 Q0 -7.5 4.6 -5 Q2.4 4 0 11 Q-2.4 4 -4.6 -5Z" fill="#ff9448"/><path d="M-2.4 -1 L1.2 -.2 M-1.6 3.4 L1 4" stroke="#e0762c" stroke-width="1.2" stroke-linecap="round"/>`,
  clover: (c) => `<path d="M0 1 Q1 7 4 11" stroke="${c}" stroke-width="2" fill="none" stroke-linecap="round"/><circle cx="0" cy="-5" r="4.6" fill="${c}"/><circle cx="-4.8" cy="1.6" r="4.6" fill="${c}"/><circle cx="4.8" cy="1.6" r="4.6" fill="${c}"/>`,
  bee: () => `<ellipse cx="-3" cy="-7" rx="4.5" ry="3.2" fill="#ffffff" transform="rotate(-25 -3 -7)"/><ellipse cx="3" cy="-7" rx="4.5" ry="3.2" fill="#ffffff" transform="rotate(25 3 -7)"/><ellipse cx="0" cy="0" rx="9" ry="6.5" fill="#ffd54a"/><path d="M-2.5 -6 L-2.5 6 M2.8 -5.6 L2.8 5.6" stroke="#4a3a12" stroke-width="2.2"/><circle cx="-6" cy="-1" r="1" fill="#4a3a12"/>`,
  pot: () => `<path d="M-9 -7 H9 V-4 H7 Q11 0 11 6 Q11 13 0 13 Q-11 13 -11 6 Q-11 0 -7 -4 H-9Z" fill="#e8a33d"/><path d="M-9 -7 H9 V-4 H-9Z" fill="#c9832a"/><path d="M-5 -4 Q-5 2 -3 2 Q-1 2 -1 -1 L-1 -4Z" fill="#ffd54a"/><rect x="-5" y="3" width="10" height="5" rx="1.5" fill="#fff4d6"/>`,
  drop: (c) => `<path d="M0 -11 C5 -4 8 1 8 4.5 A8 8 0 0 1 -8 4.5 C-8 1 -5 -4 0 -11Z" fill="${c}"/><ellipse cx="-3" cy="4" rx="1.8" ry="3" fill="#fff" opacity=".55"/>`,
  bubble: (c) => `<circle r="9" fill="${c}" fill-opacity=".18" stroke="${c}" stroke-width="2"/><path d="M-4.5 -3.5 A5.5 5.5 0 0 1 .5 -6.5" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/>`,
  shell: (c) => `<path d="M0 10 L-11 -1 Q0 -13 11 -1Z" fill="${c}" stroke="${c}" stroke-width="2" stroke-linejoin="round"/><path d="M0 9 L-6 -6 M0 9 L0 -9 M0 9 L6 -6" stroke="#fff" stroke-width="1.3" opacity=".8"/>`,
  starfish: (c) => `<path d="M0 -11 L3 -3.5 L11 -3 L4.6 2 L7 10 L0 5.4 L-7 10 L-4.6 2 L-11 -3 L-3 -3.5Z" fill="${c}" stroke="${c}" stroke-width="4" stroke-linejoin="round"/><circle cx="0" cy="0" r="1.2" fill="#fff"/><circle cx="-3" cy="-2.4" r=".9" fill="#fff"/><circle cx="3" cy="-2.4" r=".9" fill="#fff"/>`,
  flower: (c, m) => { let s = ''; for (let k = 0; k < 5; k++) { const a = rad(k * 72); s += `<circle cx="${fx(Math.sin(a) * 6)}" cy="${fx(-Math.cos(a) * 6)}" r="5.2" fill="${c}"/>`; } return `${s}<circle r="3.8" fill="${m}"/>`; },
  petal: (c) => `<path d="M0 -10 L-1.8 -7.4 C-6 -5 -6.5 3 0 9 C6.5 3 6 -5 1.8 -7.4Z" fill="${c}"/>`,
  leaf: (c, l) => `<path d="M-11 7 C-9 -6 2 -12 11 -9 C9 4 -2 10 -11 7Z" fill="${c}"/><path d="M-9 6 C-3 1 3 -3 9 -7.5" stroke="${l}" stroke-width="1.5" fill="none" stroke-linecap="round"/>`,
  foot: (c) => `<ellipse cx="0" cy="4" rx="6" ry="7" fill="${c}"/><ellipse cx="-6.5" cy="-6" rx="2.6" ry="4.2" fill="${c}" transform="rotate(-24 -6.5 -6)"/><ellipse cx="0" cy="-8.5" rx="2.6" ry="4.2" fill="${c}"/><ellipse cx="6.5" cy="-6" rx="2.6" ry="4.2" fill="${c}" transform="rotate(24 6.5 -6)"/>`,
  cloud: (c) => `<path d="M-13 6 C-17 6 -17 -1 -12 -1.5 C-12 -8 -3 -10 0 -4.5 C3 -9 11 -7 10.5 -1 C15.5 -1.5 16 6 11.5 6Z" fill="${c}"/>`,
  berry: () => `<path d="M0 11 C-9 6 -11 -2 -8 -5 C-5 -8 5 -8 8 -5 C11 -2 9 6 0 11Z" fill="#ff5d7a"/><path d="M-7 -5 L-3 -7.5 L0 -10 L3 -7.5 L7 -5 L3 -4.5 L0 -6.5 L-3 -4.5Z" fill="#6cc460"/><circle cx="-3.5" cy="0" r=".9" fill="#fff3b0"/><circle cx="3" cy="-1" r=".9" fill="#fff3b0"/><circle cx="0" cy="4" r=".9" fill="#fff3b0"/><circle cx="-4" cy="5" r=".9" fill="#fff3b0"/><circle cx="4" cy="5" r=".9" fill="#fff3b0"/>`,
  egg: (c) => `<ellipse cx="0" cy="0" rx="7.5" ry="9.5" fill="${c}" stroke="#f0d890" stroke-width="1.5"/>`,
  dot: (c) => `<circle r="4" fill="${c}"/>`,
};
const hex = (x, y, r) => { let d = ''; for (let k = 0; k < 6; k++) { const a = rad(60 * k); d += `${k ? 'L' : 'M'}${fx(x + r * Math.cos(a))} ${fx(y + r * Math.sin(a))}`; } return `${d}Z`; };
const tile = (body, w = 92, h = 92) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}' viewBox='0 0 ${w} ${h}'>${body}</svg>`)}")`;
function moonSvg(x, y, r, color) {
  const r2 = r * .86, d = r * .48, ix = (r * r - r2 * r2 + d * d) / (2 * d), iy = Math.sqrt(r * r - ix * ix);
  return `<g transform="translate(${x} ${y}) rotate(-25)"><path d="M${fx(ix)} ${fx(-iy)} A${r} ${r} 0 1 0 ${fx(ix)} ${fx(iy)} A${fx(r2)} ${fx(r2)} 0 1 1 ${fx(ix)} ${fx(-iy)}Z" fill="${color}"/></g>`;
}
function branch(c) {
  return `<path d="M-34 60 C-6 40 20 12 44 -4 C62 -16 80 -26 104 -36" stroke="${c.branch}" stroke-width="7" stroke-linecap="round" fill="none"/><path d="M30 6 C38 -8 44 -14 58 -18" stroke="${c.branch}" stroke-width="4" stroke-linecap="round" fill="none"/>`
    + stk(SH.leaf(c.leaf, '#ffffff'), 72, -8, 1.1, -30) + stk(SH.flower(c.fur, c.center), 0, 38, 1.5, 10) + stk(SH.flower(c.fur2, c.center), 46, -6, 1.3, 30)
    + stk(SH.flower(c.fur, c.center), 100, -36, 1.2) + stk(SH.flower(c.fur, c.center), 62, -24, .8, 12);
}

// ---------- 테마 표 (실제 앱으로 옮길 값) ----------
const THEMES = [
  {
    id: 'simple', name: 'Clean', desc: 'Default · the current look', kind: 'none', face: 'none', tip: 'dot', vb: '2 2 476 476',
    c: { bg: '#f4f6f7', bg2: '#eef1f3', solid: '#ffffff', field: '#ffffff', ink: '#1f2a33', muted: '#6b7680', line: '#e3e8ec', accent: '#2f6fdb', accentInk: '#ffffff', soft: '#edf3fd',
      face: '#f8f9fa', ring: '', ringLine: '#dfe3e7', hour: '#97a0a8', hourMajor: '#3f4a54', badge: '', badgeInk: '', gap: '#ffffff', hand: '#2b3640', label: '#1f2a33', shadow: '#1f2a33' },
    palette: ['#5a5a8e', '#8ecfdd', '#f3a23f', '#a6b3e7', '#f6c945', '#dcbff0', '#9fd6ae', '#f29b8a', '#7fb1e6', '#e9b3cf', '#c9d67a'],
    pattern: () => '', decor: () => '',
  },
  {
    id: 'night', name: 'Night Sky', desc: 'Dark · a black cat under the moon', kind: 'cat', face: 'blackcat', tip: 'star', dark: true,
    c: { bg: '#121939', bg2: '#222b5e', solid: '#1b2250', field: '#242d62', ink: '#eef0ff', muted: '#a7aedc', line: '#343e7a', accent: '#ffd36e', accentInk: '#1b2047', soft: '#29336e',
      face: '#1d2454', ring: '#1f1f2b', ringLine: '#4c5596', hour: '#c9cdf3', hourMajor: '#1b2047', badge: '#ffd36e', badgeInk: '#1b2047', gap: '#1d2454', hand: '#ffd36e', label: '#1b2047', shadow: '#000000',
      fur: '#23232f', furLine: '#4c5596', fur2: '#f59fc0', eye: '#ffd84d', pupil: '#15151d', nose: '#f59fc0', mouth: '#d9dcf5', cheek: '#f59fc0', whisker: '#aab0e0', bean: '#f59fc0' },
    palette: ['#8b93ff', '#f7a8c4', '#ffd479', '#6fd6c6', '#b69cff', '#ff9f7a', '#7cc4ff', '#c3e57a', '#f0a6ff', '#ffc2a8'],
    pattern: () => tile(`<g opacity='.6'>${stk(SH.sparkle('#ffe7a3'), 18, 20, .5)}${stk(SH.dot('#cfd5ff'), 60, 12, .35)}${stk(SH.sparkle('#cfd5ff'), 66, 58, .32)}${stk(SH.dot('#ffe7a3'), 26, 70, .3)}${stk(SH.dot('#cfd5ff'), 84, 84, .25)}</g>`, 96, 96),
    decor: () => moonSvg(462, -22, 30, '#ffe08a') + stk(SH.star('#ffe08a'), -8, -30, 1.1, -10) + stk(SH.sparkle('#ffffff'), 36, -50, .8) + stk(SH.sparkle('#cfd5ff'), -22, 150, 1)
      + stk(SH.star('#ffe7a3'), 506, 150, .9, 15) + stk(SH.sparkle('#ffe08a'), -12, 456, 1.2) + stk(SH.star('#cfd5ff'), 498, 462, 1, -8) + stk(SH.dot('#ffe08a'), 410, -46, .6) + stk(SH.dot('#ffffff'), 30, 498, .5),
  },
  {
    id: 'pinkcat', name: 'Pink Kitty', desc: 'Pink cat · heart-tipped hand', kind: 'cat', face: 'cat', tip: 'heart',
    c: { bg: '#ffeef4', bg2: '#fff7fa', solid: '#fffafc', field: '#ffffff', ink: '#5b2b45', muted: '#a47089', line: '#ffd7e6', accent: '#ff5f98', accentInk: '#ffffff', soft: '#ffe5ef',
      face: '#fff8fb', ring: '#ffc4d6', ringLine: '#f08db0', hour: '#a8416f', hourMajor: '#ff4f8b', badge: '#ffffff', badgeInk: '#ff4f8b', gap: '#fff8fb', hand: '#ff5f98', label: '#5b2b45', shadow: '#d0437f',
      fur: '#ffc4d6', furLine: '#f08db0', fur2: '#ff94b8', eye: '#4a2438', nose: '#ff5f98', cheek: '#ff8fb5', whisker: '#e07aa2', bean: '#ff94b8' },
    palette: ['#ff9fbe', '#ffd0a6', '#c8b5ff', '#a9e5cf', '#ffe28f', '#9fd3ff', '#ffb8d9', '#f7a58f', '#e2c2ff', '#b9ecf0'],
    pattern: (c) => tile(`<g opacity='.45'>${stk(SH.paw('#ffb3cb'), 22, 24, .8, -18)}${stk(SH.heart('#ffb3cb'), 68, 66, .6, 12)}${stk(SH.dot('#ffb3cb'), 72, 18, .45)}${stk(SH.dot('#ffb3cb'), 20, 72, .4)}</g>`),
    decor: () => stk(SH.heart('#ff8fb5'), -8, -28, 1.5, -12) + stk(SH.paw('#ffb3cb'), 490, -32, 1.4, 16) + stk(SH.sparkle('#ffc2d6'), -22, 150, 1.1) + stk(SH.heart('#ffc2d6'), 506, 150, 1.1, 10)
      + stk(SH.paw('#ff8fb5'), -12, 456, 1.35, -20) + stk(SH.heart('#ff8fb5'), 498, 460, 1.5, 8) + stk(SH.sparkle('#ffd6e5'), 40, -52, .7) + stk(SH.heart('#ffd6e5'), 452, 502, .8, -8),
  },
  {
    id: 'cheese', name: 'Cheese Kitty', desc: 'Orange tabby · fish-tipped hand', kind: 'cat', face: 'cat', tip: 'fish', tipDir: 90,
    c: { bg: '#fff5e6', bg2: '#fffaf2', solid: '#fffcf6', field: '#ffffff', ink: '#5a3818', muted: '#a07a55', line: '#f6e0c2', accent: '#f58a1f', accentInk: '#ffffff', soft: '#ffecd4',
      face: '#fffaf2', ring: '#ffb45c', ringLine: '#e0892e', hour: '#7a4513', hourMajor: '#e07a1f', badge: '#ffffff', badgeInk: '#e07a1f', gap: '#fffaf2', hand: '#e07a1f', label: '#5a3818', shadow: '#b8651a',
      fur: '#ffb45c', furLine: '#e0892e', fur2: '#ffe0b5', stripe: '#e8893a', eye: '#4a2e14', nose: '#ff7b7b', cheek: '#ff9b86', whisker: '#c9762a', bean: '#ffb0a0' },
    palette: ['#ffb45c', '#ffe0a3', '#f59f82', '#a7d8a0', '#8fcbe8', '#f7cf6b', '#d9b38c', '#f2a7a0', '#b8d98a', '#c9b8e8'],
    pattern: () => tile(`<g opacity='.45'>${stk(SH.fish('#ffcf94'), 24, 24, .8, -12)}${stk(SH.paw('#ffcf94'), 68, 66, .6, 14)}${stk(SH.dot('#ffcf94'), 72, 18, .4)}</g>`),
    decor: () => stk(SH.fish('#ffb45c'), -6, -28, 1.5, -15) + stk(SH.yarn('#ff9aa2', '#ffffff'), 490, -32, 1.4) + stk(SH.paw('#ffcf94'), -22, 150, 1.2, -10) + stk(SH.fish('#8fcbe8'), 506, 150, 1.3, 20)
      + stk(SH.yarn('#a7d8a0', '#ffffff'), -12, 456, 1.3) + stk(SH.sparkle('#ffcf94'), 498, 460, 1.3) + stk(SH.paw('#ffe0b5'), 452, 502, .9, 12),
  },
  {
    id: 'berry', name: 'Strawberry Milk', desc: 'Strawberry hat · gingham', kind: 'berry', face: 'berry', tip: 'berry', tipDir: 180,
    c: { bg: '#fff4f6', bg2: '#fff4f6', solid: '#fffdfd', field: '#ffffff', ink: '#5c2233', muted: '#a86b7c', line: '#ffdbe2', accent: '#ff4d6d', accentInk: '#ffffff', soft: '#ffe6ec',
      face: '#fffdf8', ring: '#f5536f', ringLine: '#d93d5f', hour: '#ffffff', hourHalo: '#c9304f', hourMajor: '#e8405f', badge: '#ffffff', badgeInk: '#e8405f', gap: '#fffdf8', hand: '#e8405f', label: '#5c2233', shadow: '#c9304f',
      fur: '#f5536f', furLine: '#d93d5f', leaf: '#7ccf6a', leafLine: '#4f9f45', seed: '#fff0b8', eye: '#4a1f2a', cheek: '#ffc0cc' },
    palette: ['#ff8fa3', '#ffd3dc', '#b6e3b0', '#fff0c9', '#ffb199', '#e6c3f0', '#a8dcef', '#ffe08a', '#d8b4a0', '#f9c0e0'],
    pattern: () => `${tile(`<g opacity='.55'>${stk(SH.berry(), 24, 26, .8, -12)}${stk(SH.heart('#ffc9d3'), 70, 70, .5)}</g>`, 96, 96)}, repeating-linear-gradient(90deg, rgba(255, 110, 140, .08) 0 16px, transparent 16px 32px), repeating-linear-gradient(0deg, rgba(255, 110, 140, .08) 0 16px, transparent 16px 32px)`,
    decor: () => stk(SH.berry(), -8, -28, 1.6, -15) + stk(SH.heart('#ff8fa3'), 490, -32, 1.3, 10) + stk(SH.flower('#ffffff', '#ffe08a'), -22, 150, 1.2) + stk(SH.berry(), 506, 150, 1.3, 12)
      + stk(SH.sparkle('#ffc0cc'), -12, 456, 1.2) + stk(SH.heart('#ffc0cc'), 498, 460, 1.4, -8),
  },
  {
    id: 'unicorn', name: 'Cotton Candy', desc: 'Unicorn · rainbow border', kind: 'unicorn', face: 'unicorn', tip: 'star',
    c: { bg: '#fdebf6', bg2: '#e3f3ff', solid: '#fffbfe', field: '#ffffff', ink: '#4b3a6b', muted: '#8d7fb0', line: '#eadcff', accent: '#a86cf5', accentInk: '#ffffff', soft: '#f1e8ff',
      face: '#fffcff', ring: '#fff3fa', ringLine: '#d9b8f0', hour: '#8b6cc6', hourMajor: '#a86cf5', badge: '#f3e9ff', badgeInk: '#8a4de8', gap: '#fffcff', hand: '#a86cf5', label: '#4b3a6b', shadow: '#8a5fd0',
      fur: '#fff3fa', furLine: '#d9b8f0', fur2: '#ffc6e0', horn: '#ffd66b', hornLine: '#e9a92c', mane: ['#ffb3d9', '#c7b3ff', '#a8dcff', '#b3f0d4', '#fff0a8'], eye: '#4b3a6b', cheek: '#ffb3d9' },
    palette: ['#ffb3d9', '#c7b3ff', '#b3e6ff', '#b3f5d9', '#fff0b3', '#ffc9b3', '#e0b3ff', '#b3d1ff', '#d4ffb3', '#ffd6f0'],
    pattern: () => tile(`<g opacity='.85'>${stk(SH.sparkle('#ffffff'), 20, 22, .6)}${stk(SH.star('#ffffff'), 66, 64, .45, 12)}${stk(SH.dot('#ffffff'), 70, 18, .4)}${stk(SH.dot('#ffffff'), 18, 70, .35)}</g>`),
    decor: () => stk(SH.star('#ffd66b'), -8, -30, 1.4, -10) + stk(SH.cloud('#ffffff'), 488, -30, 1.7) + stk(SH.sparkle('#c7b3ff'), -22, 150, 1.2) + stk(SH.star('#ffb3d9'), 506, 150, 1.1, 14)
      + stk(SH.cloud('#ffffff'), -8, 458, 1.5) + stk(SH.sparkle('#a8dcff'), 498, 460, 1.4) + stk(SH.sparkle('#ffd66b'), 470, 40, .7),
  },
  {
    id: 'blossom', name: 'Cherry Blossom', desc: 'Petal border · spring', kind: 'blossom', face: 'blossom', tip: 'petal', tipDir: 0,
    c: { bg: '#fff2f6', bg2: '#f3fbf1', solid: '#fffdfe', field: '#ffffff', ink: '#4e2c3a', muted: '#a17d8c', line: '#fbdde6', accent: '#ec5f92', accentInk: '#ffffff', soft: '#fde6ee',
      face: '#fffbfd', ring: '#ffd3e0', ringLine: '#f29ab8', hour: '#9c3d64', hourMajor: '#e0507f', badge: '#ffffff', badgeInk: '#e0507f', gap: '#fffbfd', hand: '#e0507f', label: '#4e2c3a', shadow: '#c9587f',
      fur: '#ffc2d4', furLine: '#f29ab8', fur2: '#ff9ebb', center: '#ffe08a', centerLine: '#efc25a', branch: '#8c6a5a', leaf: '#9ed28a', eye: '#4e2c3a', cheek: '#ff9ebb' },
    palette: ['#ffb7cc', '#fde2ea', '#b8e0b0', '#fff1c9', '#c9d9ff', '#e5c6f5', '#ffcfb0', '#a9d9cf', '#ff9ab5', '#d6e7a3'],
    pattern: () => tile(`<g opacity='.55'>${stk(SH.petal('#ffc2d4'), 20, 24, .8, -30)}${stk(SH.petal('#ffc2d4'), 64, 62, .7, 40)}${stk(SH.dot('#ffc2d4'), 72, 18, .35)}</g>`),
    decor: (c) => branch(c) + stk(SH.petal('#ffb7cc'), 490, -30, 1.3, 30) + stk(SH.petal('#ffc2d4'), -22, 180, 1.1, -20) + stk(SH.petal('#ff9ebb'), 506, 152, 1.2, 60)
      + stk(SH.petal('#ffc2d4'), -12, 458, 1.2, 10) + stk(SH.flower('#ffc2d4', '#ffe08a'), 498, 460, 1.4) + stk(SH.petal('#ffd6e2'), 458, 58, .9, -40),
  },
  {
    id: 'bunny', name: 'Bunny', desc: 'Purple bunny · carrot-tipped hand', kind: 'bunny', face: 'bunny', tip: 'carrot', tipDir: 180,
    c: { bg: '#f1eeff', bg2: '#f8f6ff', solid: '#fdfcff', field: '#ffffff', ink: '#3f3560', muted: '#8a82ad', line: '#e3ddfa', accent: '#7f6cf0', accentInk: '#ffffff', soft: '#ece8ff',
      face: '#fefdff', ring: '#e9e3f8', ringLine: '#b3a4e6', hour: '#5d4f99', hourMajor: '#ffffff', badge: '#8f7cf0', badgeInk: '#ffffff', gap: '#fefdff', hand: '#ff8a3d', label: '#3f3560', shadow: '#6a58c8',
      fur: '#e9e3f8', furLine: '#b3a4e6', fur2: '#ffc2d6', eye: '#3f3560', nose: '#ff8fb0', cheek: '#ffb3cb', bean: '#ffc2d6' },
    palette: ['#c9b8f0', '#a8e0d0', '#ffb38a', '#ffc4d6', '#fbe6a2', '#b5d4f5', '#d8e8a8', '#f0c8e8', '#ffd9b8', '#b8c4f0'],
    pattern: () => tile(`<g opacity='.4'>${stk(SH.carrot(), 22, 24, .8, -25)}${stk(SH.clover('#b8a8f0'), 68, 66, .7)}</g>`),
    decor: () => stk(SH.carrot(), -8, -26, 1.5, -20) + stk(SH.clover('#9ed28a'), 490, -30, 1.3) + stk(SH.heart('#ffc2d6'), -22, 150, 1.1, -10) + stk(SH.carrot(), 506, 152, 1.25, 25)
      + stk(SH.clover('#9ed28a'), -12, 456, 1.2) + stk(SH.sparkle('#cfc4f5'), 498, 460, 1.35),
  },
  {
    id: 'bear', name: 'Honey Bear', desc: 'Honey bear · honeycomb', kind: 'bear', face: 'bear', tip: 'drop', tipDir: 0,
    c: { bg: '#fff7e3', bg2: '#fffbf0', solid: '#fffdf7', field: '#ffffff', ink: '#4f3718', muted: '#9c7f5a', line: '#f1e1bd', accent: '#e08a1e', accentInk: '#ffffff', soft: '#fff0cf',
      face: '#fffcf2', ring: '#e8b466', ringLine: '#c48a36', hour: '#5e3d12', hourMajor: '#c77a12', badge: '#fff7e3', badgeInk: '#c77a12', gap: '#fffcf2', hand: '#c77a12', label: '#4f3718', shadow: '#9c6a20',
      fur: '#e8b466', furLine: '#c48a36', fur2: '#fff0cf', eye: '#3d2a12', nose: '#5a3a1c', cheek: '#ffab8a', bean: '#b87a3a' },
    palette: ['#f6c667', '#e0a877', '#fff1c7', '#9ccfe8', '#a9d18e', '#f4a38c', '#d7c0a3', '#ffd98a', '#c3b1e1', '#8fd3c1'],
    pattern: () => tile(`<g fill='none' stroke='#efd08a' stroke-width='1.8' opacity='.7'><path d='${hex(18, 18, 11)}'/><path d='${hex(56, 50, 11)}'/></g>${stk(SH.dot('#efd08a'), 60, 16, .45)}`, 76, 70),
    decor: () => stk(SH.bee(), -8, -26, 1.4, -10) + stk(SH.pot(), 490, -28, 1.5) + stk(SH.flower('#ffffff', '#ffd54a'), -22, 150, 1.1) + stk(SH.bee(), 506, 152, 1.15, 15)
      + stk(SH.drop('#f6c667'), -12, 456, 1.3) + stk(SH.flower('#ffe7a8', '#e8a33d'), 498, 460, 1.35),
  },
  {
    id: 'chick', name: 'Chick', desc: 'Yellow chick · flowers', kind: 'chick', face: 'chick', tip: 'flower',
    c: { bg: '#fffbe2', bg2: '#fffdf2', solid: '#fffef7', field: '#ffffff', ink: '#4a3d10', muted: '#968650', line: '#f3eab8', accent: '#f5a300', accentInk: '#ffffff', soft: '#fff3c4',
      face: '#fffef8', ring: '#ffe066', ringLine: '#eab400', hour: '#6b4f00', hourMajor: '#e08e00', badge: '#ffffff', badgeInk: '#e08e00', gap: '#fffef8', hand: '#ff8a00', label: '#4a3d10', shadow: '#c79100',
      fur: '#ffe066', furLine: '#eab400', fur2: '#ffc93c', beak: '#ff9a1f', beak2: '#f07c00', eye: '#3d3210', cheek: '#ffb0a8' },
    palette: ['#ffe066', '#ffb347', '#b7e4a0', '#a0d8ff', '#ffc4d0', '#fff3b0', '#f6a38b', '#c9e8a0', '#d3c4ff', '#ffd9a0'],
    pattern: () => tile(`<g opacity='.5'>${stk(SH.flower('#f5dc6a', '#ffffff'), 22, 22, .7)}${stk(SH.dot('#f5dc6a'), 68, 66, .5)}${stk(SH.flower('#ffffff', '#f5dc6a'), 70, 20, .45)}</g>`),
    decor: () => stk(SH.flower('#ffffff', '#ffb000'), -8, -26, 1.4) + stk(SH.cloud('#ffffff'), 488, -30, 1.6) + stk(SH.sparkle('#ffd84d'), -22, 150, 1.1) + stk(SH.flower('#ffc4d0', '#ffe066'), 506, 152, 1.2)
      + stk(SH.egg('#fffaf0'), -12, 456, 1.3, -12) + stk(SH.flower('#ffffff', '#ffb000'), 498, 460, 1.35),
  },
  {
    id: 'ocean', name: 'Whale Ocean', desc: 'Round porthole · bubbles', kind: 'ocean', face: 'whale', tip: 'bubble',
    c: { bg: '#e2f6fd', bg2: '#d6f3f1', solid: '#fbfeff', field: '#ffffff', ink: '#163c50', muted: '#5d8597', line: '#cdeaf2', accent: '#159fc4', accentInk: '#ffffff', soft: '#dff4fa',
      face: '#f3fbff', ring: '#86d3e6', ringLine: '#3e9fbd', hour: '#0c4e66', hourMajor: '#0f86a8', badge: '#ffffff', badgeInk: '#0f86a8', gap: '#f3fbff', hand: '#0f86a8', label: '#163c50', shadow: '#1d7fa0',
      fur: '#6ec3e6', furLine: '#3a93bd', fur2: '#e6f7ff', rivet: '#e9fbff', eye: '#163c50', cheek: '#ffb4c2' },
    palette: ['#7fd3e6', '#4fb3d9', '#ffb4a2', '#f9e0a5', '#a8e6cf', '#b5b9ff', '#ffd1e1', '#8ee3c8', '#c3eaff', '#ffc98b'],
    pattern: () => tile(`<g opacity='.55'>${stk(SH.bubble('#9fdcef'), 20, 22, .8)}${stk(SH.bubble('#9fdcef'), 64, 64, .55)}${stk(SH.bubble('#9fdcef'), 74, 22, .35)}</g>`),
    decor: () => stk(SH.bubble('#7fd3e6'), -8, -26, 1.3) + stk(SH.bubble('#7fd3e6'), 18, -50, .7) + stk(SH.bubble('#9fdcef'), -26, 6, .6) + stk(SH.fish('#ffb4a2'), -22, 150, [-1.4, 1.4])
      + stk(SH.shell('#ffd1e1'), 506, 164, 1.4) + `<path d="M-8 510 C-18 490 2 478 -8 460 C-18 442 -2 432 -10 414" stroke="#7fd08a" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M10 512 C2 500 16 492 10 480" stroke="#5fbf8f" stroke-width="5" stroke-linecap="round" fill="none"/>`
      + stk(SH.starfish('#ffc98b'), 40, 500, 1.1, 12) + stk(SH.fish('#7fd3e6'), 498, 462, 1.3) + stk(SH.bubble('#9fdcef'), 510, 52, .6),
  },
  {
    id: 'dino', name: 'Dino', desc: 'Green dino · footprints', kind: 'dino', face: 'dino', tip: 'leaf', tipDir: -40,
    c: { bg: '#edf9e6', bg2: '#f6fcf2', solid: '#fbfff8', field: '#ffffff', ink: '#24422a', muted: '#6c8a70', line: '#d5ecd0', accent: '#35a553', accentInk: '#ffffff', soft: '#e0f4da',
      face: '#fbfff8', ring: '#8fd18a', ringLine: '#4f9f5a', hour: '#1f4f27', hourMajor: '#2f8f47', badge: '#ffffff', badgeInk: '#2f8f47', gap: '#fbfff8', hand: '#2f8f47', label: '#24422a', shadow: '#2f7a40',
      fur: '#8fd18a', furLine: '#4f9f5a', fur2: '#d8f3c8', spike: '#ffb35c', spikeLine: '#e08a2e', eye: '#24422a', cheek: '#ffb3a0' },
    palette: ['#8fd18a', '#5fbf8f', '#ffb35c', '#ffe07a', '#8ec9f0', '#d9b38c', '#c5e86c', '#f59c8b', '#b9a7e8', '#a6e3e0'],
    pattern: () => tile(`<g opacity='.45'>${stk(SH.leaf('#a8dc9c', '#ffffff'), 24, 24, .8, -20)}${stk(SH.foot('#a8dc9c'), 68, 66, .7, 15)}</g>`),
    decor: () => stk(SH.leaf('#8fd18a', '#ffffff'), -8, -26, 1.5, -20) + stk(SH.foot('#a8dc9c'), 490, -30, 1.3, 20) + stk(SH.leaf('#5fbf8f', '#ffffff'), -22, 150, 1.2, 40) + stk(SH.foot('#a8dc9c'), 506, 152, 1.1, -10)
      + stk(SH.leaf('#8fd18a', '#ffffff'), -12, 456, 1.4, 10) + stk(SH.foot('#a8dc9c'), 498, 460, 1.3, 25),
  },
];
const themeById = (id) => THEMES.find((t) => t.id === id) || THEMES[0];
const patCache = new Map();
const patternOf = (t) => { if (!patCache.has(t.id)) patCache.set(t.id, t.pattern(t.c)); return patCache.get(t.id); };
const bgOf = (t) => { const p = patternOf(t); return `${p ? `${p}, ` : ''}linear-gradient(165deg, ${t.c.bg}, ${t.c.bg2})`; };

// ---------- 캐릭터 머리(테두리 뒤·앞) ----------
function catEar(deg, c, scale = 1) {
  const [x, y] = P(RING - 16, deg);
  return `<g transform="translate(${x} ${y}) rotate(${deg}) scale(${scale})"><path d="M-44 18 Q-40 -24 -12 -60 Q0 -74 12 -60 Q40 -24 44 18Z" fill="${c.fur}" stroke="${c.furLine}" stroke-width="4" stroke-linejoin="round"/><path d="M-25 10 Q-22 -16 -6 -40 Q0 -48 6 -40 Q22 -16 25 10Z" fill="${c.fur2}"/></g>`;
}
function bunnyEar(deg, tilt, c) {
  const [x, y] = P(RING - 18, deg);
  return `<g transform="translate(${x} ${y}) rotate(${deg + tilt})"><path d="M-22 20 C-30 -36 -22 -92 0 -94 C22 -92 30 -36 22 20Z" fill="${c.fur}" stroke="${c.furLine}" stroke-width="4" stroke-linejoin="round"/><path d="M-11 8 C-15 -30 -11 -72 0 -74 C11 -72 15 -30 11 8Z" fill="${c.fur2}"/></g>`;
}
function bearEar(deg, c) {
  const [x, y] = P(RING - 4, deg), [ix, iy] = P(RING + 3, deg);
  return `<circle cx="${x}" cy="${y}" r="38" fill="${c.fur}" stroke="${c.furLine}" stroke-width="4"/><circle cx="${ix}" cy="${iy}" r="21" fill="${c.fur2}"/>`;
}
function paw(deg, c) {
  const [x, y] = P(RING + 1, deg);
  return `<g transform="translate(${x} ${y}) rotate(${deg + 180})"><ellipse cx="0" cy="6" rx="24" ry="18" fill="${c.fur}" stroke="${c.furLine}" stroke-width="4"/><ellipse cx="-11" cy="-1" rx="4.4" ry="5.2" fill="${c.bean}"/><ellipse cx="0" cy="-5" rx="4.4" ry="5.2" fill="${c.bean}"/><ellipse cx="11" cy="-1" rx="4.4" ry="5.2" fill="${c.bean}"/><ellipse cx="0" cy="10" rx="8.5" ry="6.5" fill="${c.bean}"/></g>`;
}
function dinoFoot(deg, c) {
  const [x, y] = P(RING + 1, deg);
  return `<g transform="translate(${x} ${y}) rotate(${deg + 180})"><ellipse cx="0" cy="7" rx="25" ry="17" fill="${c.fur}" stroke="${c.furLine}" stroke-width="4"/><path d="M-14 -5 L-10 -14 L-6 -5Z M-4 -7 L0 -16 L4 -7Z M6 -5 L10 -14 L14 -5Z" fill="#ffffff" stroke="${c.furLine}" stroke-width="2" stroke-linejoin="round"/></g>`;
}
function tuft(c) {
  const f = (rot, s) => `<path transform="translate(${C} ${C - RING + 8}) rotate(${rot}) scale(${s})" d="M0 8 C-15 -10 -12 -40 3 -54 C11 -36 15 -12 0 8Z" fill="${c.fur2}" stroke="${c.furLine}" stroke-width="3.5" stroke-linejoin="round"/>`;
  return f(-32, .78) + f(32, .78) + f(0, 1);
}
function wings(c) {
  return [-108, 108].map((d) => { const [x, y] = P(RING - 8, d); return `<g transform="translate(${x} ${y}) rotate(${d}) scale(${d < 0 ? -1 : 1} 1)"><path d="M-22 12 C-24 -10 -12 -30 2 -32 C8 -22 16 -12 22 12Z" fill="${c.fur2}" stroke="${c.furLine}" stroke-width="3.5" stroke-linejoin="round"/></g>`; }).join('');
}
function feet(c) {
  return [163, 197].map((d) => { const [x, y] = P(RING + 1, d); return `<g transform="translate(${x} ${y}) rotate(${d + 180})" stroke="${c.beak}" stroke-width="6.5" stroke-linecap="round" fill="none"><path d="M0 -3 L-9 15 M0 -3 L0 18 M0 -3 L9 15"/></g>`; }).join('');
}
function horn(c) {
  return `<g transform="translate(${C} ${C - RING + 14})"><path d="M-16 4 L0 -66 L16 4Z" fill="${c.horn}" stroke="${c.hornLine}" stroke-width="3.5" stroke-linejoin="round"/><path d="M-12 -10 L10 -17 M-9 -25 L8 -31 M-6 -40 L5 -44 M-3 -53 L3 -55" stroke="${c.hornLine}" stroke-width="3" stroke-linecap="round"/></g>`;
}
function mane(c) {
  // 솜사탕 갈기: 몽글몽글한 뭉치. 테두리를 먼저 한 겹 깔고 색을 얹어 뭉치끼리 이어 보이게
  const puffs = [[-116, 17], [-99, 20], [-81, 22], [-63, 23], [-46, 24], [66, 13], [52, 15]];
  let edge = '', fill = '';
  puffs.forEach(([d, r], i) => {
    const [x, y] = P(RING + 4, d), color = c.mane[i % c.mane.length];
    for (const [dx, dy, k] of [[0, 0, 1], [r * .62, -r * .42, .64], [-r * .6, r * .38, .6], [r * .1, r * .72, .5]]) {
      edge += `<circle cx="${fx(x + dx)}" cy="${fx(y + dy)}" r="${fx(r * k + 3)}" fill="${c.furLine}"/>`;
      fill += `<circle cx="${fx(x + dx)}" cy="${fx(y + dy)}" r="${fx(r * k)}" fill="${color}"/>`;
    }
  });
  return edge + fill;
}
function spikes(c) {
  return [-64, -48, -32, -16, 0, 16, 32, 48, 64].map((d) => { const [x, y] = P(RING - 4, d); return `<g transform="translate(${x} ${y}) rotate(${d}) scale(${fx(1 - Math.abs(d) / 220)})"><path d="M-17 10 Q-9 -14 0 -32 Q9 -14 17 10Z" fill="${c.spike}" stroke="${c.spikeLine}" stroke-width="3.5" stroke-linejoin="round"/></g>`; }).join('');
}
function leafCrown(c) {
  const leaf = (rot) => `<path transform="translate(${C} ${C - RING + 6}) rotate(${rot})" d="M0 4 C-12 -6 -12 -30 0 -42 C12 -30 12 -6 0 4Z" fill="${c.leaf}" stroke="${c.leafLine}" stroke-width="3.5" stroke-linejoin="round"/>`;
  return [-72, -36, 36, 72].map(leaf).join('') + leaf(0) + `<path d="M${C} ${C - RING - 24} q 2 -14 12 -20" stroke="${c.leafLine}" stroke-width="6" stroke-linecap="round" fill="none"/>`;
}
function whale(c) {
  const [x, y] = P(RING + 38, 44);
  return `<g transform="translate(${x} ${y}) rotate(10)"><path d="M-18 -30 C-20 -44 -30 -50 -38 -46 M-18 -30 C-15 -45 -5 -52 3 -48 M-18 -30 L-18 -52" stroke="#8fd8ef" stroke-width="4.5" stroke-linecap="round" fill="none"/>`
    + `<path d="M34 2 C44 -2 50 -14 48 -26 C56 -22 64 -18 68 -10 C60 -8 52 -2 50 6 C58 8 64 14 66 22 C56 20 46 14 38 12Z" fill="${c.fur}" stroke="${c.furLine}" stroke-width="3.5" stroke-linejoin="round"/>`
    + `<path d="M-46 8 C-46 -18 -24 -28 0 -27 C24 -26 42 -12 42 4 C42 20 26 28 4 28 C-22 28 -46 26 -46 8Z" fill="${c.fur}" stroke="${c.furLine}" stroke-width="3.5"/>`
    + `<path d="M-41 14 C-28 23 12 25 35 13 C27 23 13 26 1 26 C-19 26 -35 23 -41 14Z" fill="${c.fur2}"/>`
    + `<circle cx="-26" cy="-4" r="3.8" fill="${c.eye}"/><circle cx="-25" cy="-5.5" r="1.3" fill="#fff"/><ellipse cx="-19" cy="7" rx="6" ry="3.4" fill="${c.cheek}" opacity=".85"/><path d="M-38 6 Q-33 11 -28 8" stroke="${c.eye}" stroke-width="2.2" fill="none" stroke-linecap="round"/></g>`;
}
function scallop() {
  const n = 24, rIn = 226, rCtl = 260; let d = '';
  for (let i = 0; i < n; i += 1) {
    const a0 = i * 360 / n - 180 / n, a1 = a0 + 360 / n, [x0, y0] = P(rIn, a0), [x1, y1] = P(rIn, a1), [qx, qy] = P(rCtl, (a0 + a1) / 2);
    d += `${i ? '' : `M${x0} ${y0}`} Q${qx} ${qy} ${x1} ${y1}`;
  }
  return `${d}Z`;
}
const around = (n, r, off, fn) => { let s = ''; for (let i = 0; i < n; i += 1) { const d = off + i * 360 / n, [x, y] = P(r, d); s += fn(x, y, d); } return s; };

function crownBack(t) {
  const c = t.c;
  switch (t.kind) {
    case 'cat': return catEar(-40, c) + catEar(40, c);
    case 'bunny': return bunnyEar(-18, -4, c) + bunnyEar(22, 28, c);
    case 'bear': return bearEar(-42, c) + bearEar(42, c);
    case 'chick': return wings(c) + tuft(c);
    case 'unicorn': return mane(c) + catEar(-30, c, .7) + catEar(30, c, .7) + horn(c);
    case 'dino': return spikes(c);
    case 'berry': return leafCrown(c);
    default: return '';
  }
}
function crownFront(t) {
  const c = t.c;
  switch (t.kind) {
    case 'cat': case 'bunny': case 'bear': return paw(157, c) + paw(203, c);
    case 'chick': return feet(c);
    case 'dino': return dinoFoot(157, c) + dinoFoot(203, c);
    case 'ocean': return whale(c);
    default: return '';
  }
}
function headSvg(t, uid) {
  const c = t.c;
  if (!c.ring) return `<circle cx="${C}" cy="${C}" r="${R}" fill="${c.face}" stroke="${c.ringLine}" stroke-width="1.5"/>`;
  const line = t.id === 'unicorn' ? `url(#rb-${uid})` : c.ringLine, sw = t.id === 'unicorn' ? 8 : 4;
  let s = t.kind === 'blossom'
    ? `<path d="${scallop()}" fill="${c.ring}" stroke="${line}" stroke-width="${sw}" stroke-linejoin="round"/>`
    : `<circle cx="${C}" cy="${C}" r="${RING}" fill="${c.ring}" stroke="${line}" stroke-width="${sw}"/>`;
  if (t.id === 'cheese') s += [-22.5, -7.5, 7.5, 22.5, -98, -82, 82, 98].map((d) => { const [x1, y1] = P(RING - 11, d), [x2, y2] = P(RING + 1, d); return `<path d="M${x1} ${y1} L${x2} ${y2}" stroke="${c.stripe}" stroke-width="6" stroke-linecap="round"/>`; }).join('');
  if (t.kind === 'berry') s += around(24, RING - 11, 7.5, (x, y, d) => `<ellipse cx="${x}" cy="${y}" rx="2.6" ry="4.2" fill="${c.seed}" transform="rotate(${d} ${x} ${y})"/>`);
  if (t.kind === 'ocean') s += around(12, RING - 10, 7.5, (x, y) => `<circle cx="${x}" cy="${y}" r="4" fill="${c.rivet}" stroke="${c.furLine}" stroke-width="1.8"/>`);
  s += `<circle cx="${C}" cy="${C}" r="${R}" fill="${c.face}" stroke="${c.ringLine}" stroke-width="3"/>`;
  if (t.kind === 'ocean') { const [a, b] = P(R - 16, -64), [e, f] = P(R - 16, -24); s += `<path d="M${a} ${b} A${R - 16} ${R - 16} 0 0 1 ${e} ${f}" stroke="#ffffff" stroke-width="7" stroke-linecap="round" fill="none" opacity=".8"/>`; }
  return s;
}

// ---------- 가운데 얼굴 ----------
const eyes = (c, dx = 14, y = -5, rx = 4.6, ry = 6) => [-1, 1].map((k) => `<ellipse cx="${k * dx}" cy="${y}" rx="${rx}" ry="${ry}" fill="${c.eye}"/><circle cx="${fx(k * dx + 1.6)}" cy="${fx(y - ry * .42)}" r="1.7" fill="#fff"/>`).join('');
const cheeks = (c, dx = 24, y = 10, rx = 7.5, ry = 4.6) => `<ellipse cx="${-dx}" cy="${y}" rx="${rx}" ry="${ry}" fill="${c.cheek}" opacity=".7"/><ellipse cx="${dx}" cy="${y}" rx="${rx}" ry="${ry}" fill="${c.cheek}" opacity=".7"/>`;
const disc = (c) => `<circle r="42" fill="${c.fur}" stroke="${c.furLine}" stroke-width="4"/>`;
const heartNose = (color, y = 3) => `<path d="M0 ${y + 7} C-4.4 ${y + 4} -5.8 ${y + 1.4} -3.4 ${y} C-2 ${y - .8} -.6 ${y - .2} 0 ${y + 1} C.6 ${y - .2} 2 ${y - .8} 3.4 ${y} C5.8 ${y + 1.4} 4.4 ${y + 4} 0 ${y + 7}Z" fill="${color}"/>`;
const catMouth = (color) => `<path d="M-7.5 13 Q-3.8 18 0 13.4 Q3.8 18 7.5 13" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round"/>`;
const catWhiskers = (color) => `<path d="M-29 4 L-50 -1 M-29 11 L-51 13 M29 4 L50 -1 M29 11 L51 13" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/>`;
function face(t) {
  const c = t.c;
  switch (t.face) {
    case 'cat': return disc(c) + (t.id === 'cheese' ? `<path d="M-8 -39 L-5.5 -29 M0 -41 L0 -30 M8 -39 L5.5 -29" stroke="${c.stripe}" stroke-width="4" stroke-linecap="round"/>` : '')
      + cheeks(c) + eyes(c) + heartNose(c.nose) + catMouth(c.eye) + catWhiskers(c.whisker);
    case 'blackcat': return disc(c) + cheeks(c, 25, 11) + [-1, 1].map((k) => `<circle cx="${k * 15}" cy="-5" r="8.5" fill="${c.eye}"/><ellipse cx="${k * 15}" cy="-5" rx="2.8" ry="6.4" fill="${c.pupil}"/><circle cx="${k * 15 + 3}" cy="-8.4" r="2" fill="#fff"/>`).join('')
      + heartNose(c.nose, 5) + catMouth(c.mouth) + catWhiskers(c.whisker);
    case 'bunny': return disc(c) + cheeks(c, 23, 9) + eyes(c, 14, -6, 4.4, 5.4) + `<ellipse cx="0" cy="4" rx="4.8" ry="3.4" fill="${c.nose}"/><path d="M0 7.4 V11" stroke="${c.eye}" stroke-width="2" stroke-linecap="round"/><path d="M-3.6 11 H3.6 V16 Q3.6 17.8 1.8 17.8 H-1.8 Q-3.6 17.8 -3.6 16Z" fill="#fff" stroke="${c.eye}" stroke-width="1.4"/><path d="M0 11 V17.6" stroke="${c.eye}" stroke-width="1.1"/>`;
    case 'bear': return disc(c) + cheeks(c, 27, 6) + eyes(c, 15, -9, 4.3, 5) + `<ellipse cx="0" cy="10" rx="17" ry="13" fill="${c.fur2}"/><ellipse cx="0" cy="4.5" rx="6.4" ry="4.6" fill="${c.nose}"/><path d="M0 9 V12.5 M-6 14 Q-3 17.5 0 12.5 Q3 17.5 6 14" stroke="${c.nose}" stroke-width="2" fill="none" stroke-linecap="round"/>`;
    case 'chick': return disc(c) + cheeks(c, 24, 9) + eyes(c, 14, -7, 4.6, 5.6) + `<path d="M-7 4.2 Q0 13 7 4.2 Q0 7.5 -7 4.2Z" fill="${c.beak2}"/><path d="M-9 3 Q0 -3.5 9 3 Q0 6.5 -9 3Z" fill="${c.beak}"/>`;
    case 'unicorn': return disc(c) + cheeks(c, 24, 9) + `<path d="M-21 -2 Q-15 -10 -9 -2 M9 -2 Q15 -10 21 -2" stroke="${c.eye}" stroke-width="2.8" fill="none" stroke-linecap="round"/><path d="M-21 -2 L-24.5 -5 M21 -2 L24.5 -5" stroke="${c.eye}" stroke-width="2" stroke-linecap="round"/><path d="M-6 10 Q0 15.5 6 10" stroke="${c.eye}" stroke-width="2.2" fill="none" stroke-linecap="round"/>` + stk(SH.sparkle('#ffd66b'), 26, -22, .5);
    case 'whale': return disc(c) + `<path d="M-40.8 10 A42 42 0 0 0 40.8 10Z" fill="${c.fur2}"/><circle r="42" fill="none" stroke="${c.furLine}" stroke-width="4"/>` + cheeks(c, 24, 4) + eyes(c, 15, -8, 4.2, 5) + `<path d="M-9 4 Q0 12 9 4" stroke="${c.eye}" stroke-width="2.4" fill="none" stroke-linecap="round"/><ellipse cx="-14" cy="-25" rx="7" ry="3.4" fill="#fff" opacity=".5" transform="rotate(-20 -14 -25)"/>`;
    case 'dino': return disc(c) + `<circle cx="24" cy="-22" r="5" fill="${c.fur2}"/><circle cx="31" cy="-9" r="3.4" fill="${c.fur2}"/><circle cx="-27" cy="-20" r="4" fill="${c.fur2}"/>` + cheeks(c, 25, 10) + eyes(c, 14, -8, 4.6, 5.6)
      + `<circle cx="-4.5" cy="4" r="1.7" fill="${c.furLine}"/><circle cx="4.5" cy="4" r="1.7" fill="${c.furLine}"/><path d="M-13 11 Q0 22 13 11" stroke="${c.eye}" stroke-width="2.4" fill="none" stroke-linecap="round"/><path d="M-8 14.6 L-5.6 18.8 L-3.4 15.8Z M8 14.6 L5.6 18.8 L3.4 15.8Z" fill="#fff" stroke="${c.eye}" stroke-width="1" stroke-linejoin="round"/>`;
    case 'berry': return disc(c) + [[-26, -16], [26, -17], [-31, 6], [31, 7], [-15, 27], [15, 28], [0, 32], [-9, -29], [9, -29]].map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="1.8" ry="2.8" fill="${c.seed}"/>`).join('')
      + `<g transform="translate(0 -37)"><path d="M0 2 C-6 -4 -18 -4 -24 3 C-15 7 -7 6 0 3 C7 6 15 7 24 3 C18 -4 6 -4 0 2Z" fill="${c.leaf}" stroke="${c.leafLine}" stroke-width="2.4" stroke-linejoin="round"/><path d="M0 1 L1.5 -9" stroke="${c.leafLine}" stroke-width="3.4" stroke-linecap="round"/></g>`
      + cheeks(c, 23, 9) + eyes(c, 13, -3, 4.3, 5.2) + `<path d="M-6 9 Q0 15 6 9" stroke="${c.eye}" stroke-width="2.2" fill="none" stroke-linecap="round"/>`;
    case 'blossom': {
      let s = '';
      for (let k = 0; k < 5; k += 1) { const a = rad(k * 72), x = fx(Math.sin(a) * 25), y = fx(-Math.cos(a) * 25); s += `<ellipse cx="${x}" cy="${y}" rx="17" ry="20" fill="${c.fur}" stroke="${c.furLine}" stroke-width="2.5" transform="rotate(${k * 72} ${x} ${y})"/>`; }
      return `${s}<circle r="21" fill="${c.center}" stroke="${c.centerLine}" stroke-width="2.5"/>${cheeks(c, 12, 4, 3.6, 2.3)}${eyes(c, 7, -3, 2.4, 3)}<path d="M-4.5 5 Q0 9 4.5 5" stroke="${c.eye}" stroke-width="1.8" fill="none" stroke-linecap="round"/>`;
    }
    default: return `<circle r="28" fill="#fff" stroke="${c.ringLine}" stroke-width="2"/><circle r="6" fill="${c.hand}"/>`;
  }
}
const faceIcon = (t) => (t.face === 'none'
  ? `<svg viewBox="-24 -24 48 48" aria-hidden="true"><circle r="20" fill="#fff" stroke="${t.c.ringLine}" stroke-width="3"/><path d="M0 -11 V0 L8 5" stroke="${t.c.hand}" stroke-width="3.4" stroke-linecap="round" fill="none"/></svg>`
  : `<svg viewBox="-54 -54 108 108" aria-hidden="true">${face(t)}</svg>`);

// ---------- 바늘 끝 ----------
function tipSvg(t, deg) {
  const c = t.c;
  const shape = {
    dot: `<circle r="4.5" fill="${c.hand}"/>`,
    heart: stk(SH.heart(c.hand), 0, 1.5, .78),
    star: stk(SH.star(c.hand), 0, .5, .74),
    fish: stk(SH.fish(c.hand), 0, 0, .78),
    berry: stk(SH.berry(), 0, 0, .8),
    carrot: stk(SH.carrot(), 0, 0, .78),
    drop: stk(SH.drop('#f6b53d'), 0, .5, .8),
    flower: stk(SH.flower(c.hand, '#ffffff'), 0, 0, .78),
    petal: stk(SH.petal(c.hand), 0, 0, .9),
    bubble: stk(SH.bubble(c.hand), 0, 0, .8),
    leaf: stk(SH.leaf(c.hand, '#ffffff'), 0, 0, .78),
  }[t.tip];
  const inner = t.tipDir === undefined ? shape : `<g transform="rotate(${fx(deg + t.tipDir)})">${shape}</g>`;
  return `<circle r="12.5" fill="${c.face}" stroke="${c.hand}" stroke-width="2.5"/>${inner}`;
}

// ---------- 색: 한 시간표 안에서 이름이 다르면 겹치지 않게 ----------
function colorMapFor(list, t) {
  const pal = t.palette, used = new Set(), map = new Map();
  for (const it of list) {
    if (map.has(it.name)) continue;
    if (used.size >= pal.length) used.clear();
    let i = hash(it.name) % pal.length;
    for (let k = 0; used.has(i) && k < pal.length; k += 1) i = (i + 1) % pal.length;
    used.add(i); map.set(it.name, pal[i]);
  }
  return map;
}
const labelInk = (hexc, t) => (lum(hexc) < 140 ? '#ffffff' : t.c.label);

// ---------- 원 그리기 ----------
function wedgePath(s, l, r0 = HUB + 2, r1 = R - 4) {
  if (l >= DAY) return `M ${C} ${C - r1} A ${r1} ${r1} 0 1 1 ${C - .01} ${C - r1} Z`;
  const [x1, y1] = PM(r1, s), [x2, y2] = PM(r1, s + l), [x3, y3] = PM(r0, s + l), [x4, y4] = PM(r0, s);
  const big = l > DAY / 2 ? 1 : 0;
  return `M${x4} ${y4} L${x1} ${y1} A${r1} ${r1} 0 ${big} 1 ${x2} ${y2} L${x3} ${y3} A${r0} ${r0} 0 ${big} 0 ${x4} ${y4}Z`;
}
const shortName = (name, l) => { const max = l >= 150 ? 8 : l >= 90 ? 6 : 4; return [...name].length > max ? `${[...name].slice(0, max - 1).join('')}…` : name; };
// 부채꼴 이름: 가로로 다 들어가면 가로, 아니면 반지름 방향으로 돌려 쓴다. 글자를 먼저 줄이고, 그래도 넘치면 그때 자른다.
const LABEL_MAX = 15, LABEL_MIN = 10.5;
const charEm = (ch) => (/[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/u.test(ch) ? 1 : ch === ' ' ? .32 : /[·.,:'()\-]/u.test(ch) ? .4 : .62);
const textEm = (chars) => chars.reduce((sum, ch) => sum + charEm(ch), 0) * 1.04;
function fitLabel(name, s, l) {
  const chars = [...name], em = textEm(chars), half = rad(degOf(Math.min(l, DAY / 2)) / 2);
  const d = degOf(mod(s + l / 2)), rotate = fx(d < 180 ? d - 90 : d + 90);
  const thickAt = (r) => 2 * r * Math.sin(half), cosD = Math.abs(Math.cos(rad(d))), sinD = Math.abs(Math.sin(rad(d)));
  const radii = l >= 240 ? [.56, .64, .72] : [.64, .72, .8, .56];
  for (let size = LABEL_MAX; size >= 12.5; size -= .5) {
    const halfW = em * size / 2, halfH = size * .6;
    const alongTangent = halfW * cosD + halfH * sinD, alongRadius = halfW * sinD + halfH * cosD;
    for (const k of radii) {
      const r = R * k;
      if (alongTangent <= r * Math.sin(half) * .86 && r - alongRadius >= HUB + 6 && r + alongRadius <= R - 6) return { text: name, size, r: fx(r) };
    }
  }
  const outer = R - 8, inner = HUB + 8, radial = outer - inner;
  for (let size = LABEL_MAX; size >= LABEL_MIN; size -= .5) {
    const width = Math.min(em * size, radial), r = outer - width / 2;
    if (thickAt(outer - width) < size * 1.05) continue;
    let text = name;
    if (em * size > radial) {
      if (size > LABEL_MIN) continue;
      const room = radial / size / 1.04 - .8;
      let used = 0, kept = [];
      for (const ch of chars) { if (used + charEm(ch) > room) break; used += charEm(ch); kept.push(ch); }
      if (!kept.length) return null;
      text = `${kept.join('').trimEnd()}…`;
    }
    return { text, size, r, rotate };
  }
  return null;
}
function hoursSvg(t) {
  const c = t.c; let s = '';
  for (let h = 0; h < 24; h += 1) {
    const major = h % 6 === 0, deg = h * 15, [x, y] = P(210, deg);
    if (!c.ring) {
      const [a, b] = P(R + 2, deg), [e, f] = P(R + (major ? 10 : 6), deg);
      s += `<line x1="${a}" y1="${b}" x2="${e}" y2="${f}" stroke="${major ? '#8b949c' : '#c9ced4'}" stroke-width="${major ? 1.8 : 1.2}"/>`;
    }
    if (major && c.badge) s += `<circle cx="${x}" cy="${y}" r="14.5" fill="${c.badge}" stroke="${c.ringLine}" stroke-width="2"/>`;
    const fill = major ? (c.badge ? c.badgeInk : c.hourMajor) : c.hour;
    const halo = !major && c.hourHalo ? ` stroke="${c.hourHalo}" stroke-width="3" paint-order="stroke"` : '';
    s += `<text class="hr${major ? ' mj' : ''}" x="${x}" y="${y}" fill="${fill}"${halo}>${h}</text>`;
  }
  return s;
}
function dialSvg(t, list, opt = {}) {
  const c = t.c, uid = opt.uid || 'main', mini = !!opt.mini;
  const cmap = colorMapFor(list, t), sel = list.find((it) => it.id === opt.selectedId);
  const p = [`<defs>${t.id === 'unicorn' ? `<linearGradient id="rb-${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff9fd0"/><stop offset=".3" stop-color="#c3a6ff"/><stop offset=".55" stop-color="#8fd3ff"/><stop offset=".8" stop-color="#9ff0c8"/><stop offset="1" stop-color="#ffe58f"/></linearGradient>` : ''}<filter id="sh-${uid}" x="-20%" y="-20%" width="140%" height="145%"><feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="${c.shadow}" flood-opacity="${t.dark ? .6 : .2}"/></filter></defs>`];
  p.push(`<g class="decor">${t.decor(c)}</g>`);
  p.push(`<g class="crown" filter="url(#sh-${uid})">${crownBack(t)}${headSvg(t, uid)}${crownFront(t)}</g>`);
  p.push(hoursSvg(t));
  for (const it of list) {
    const l = len(it), fill = cmap.get(it.name);
    const cls = `wedge${it.id === opt.selectedId ? ' sel' : ''}${(sel || opt.draft) && it.id !== opt.selectedId ? ' dim' : ''}`;
    p.push(mini
      ? `<path class="wedge" d="${wedgePath(it.s, l)}" fill="${fill}" stroke="${c.gap}"/>`
      : `<path class="${cls}" data-id="${it.id}" d="${wedgePath(it.s, l)}" fill="${fill}" stroke="${c.gap}" tabindex="0" role="button" aria-label="${esc(`${it.name}, from ${hhmm(it.s)} to ${endText(it.e)}`)}"><title>${esc(`${it.name} ${hhmm(it.s)}–${endText(it.e)}`)}</title></path>`);
  }
  const deg = degOf(nowMin()), [hx, hy] = P(R - 23, deg), [tx, ty] = P(R - 10, deg);
  p.push(`<line class="hand" x1="${C}" y1="${C}" x2="${hx}" y2="${hy}" stroke="${c.hand}" stroke-width="4" stroke-linecap="round"/>`);
  if (!mini) {
    for (const it of list) {
      const fit = fitLabel(it.name, it.s, len(it));
      if (!fit) continue;
      const [x, y] = PM(fit.r, it.s + len(it) / 2);
      const rotate = fit.rotate ? ` transform="rotate(${fit.rotate} ${x} ${y})"` : '';
      p.push(`<text class="wlabel" x="${x}" y="${y}"${rotate} style="font-size:${fit.size}px" fill="${labelInk(cmap.get(it.name), t)}">${esc(fit.text)}</text>`);
    }
  }
  if (opt.draft) p.push(`<path class="ghost" d="${wedgePath(opt.draft.s, mod(opt.draft.e - opt.draft.s) || DAY)}" fill="${c.accent}" fill-opacity=".2" stroke="${c.accent}" stroke-width="2" stroke-dasharray="6 5"/>`);
  p.push(`<g class="hand" transform="translate(${tx} ${ty})">${tipSvg(t, deg)}</g>`);
  p.push(`<g class="hub" transform="translate(${C} ${C}) scale(${fx(HUB / 42)})">${face(t)}</g>`);
  if (sel && !mini) {
    for (const [edge, m] of [['s', sel.s], ['e', sel.e]]) {
      const [x, y] = PM(R - 4, m);
      p.push(`<circle class="handle" data-edge="${edge}" cx="${x}" cy="${y}" r="9" fill="#ffffff" stroke="${c.accent}" stroke-width="3.5"><title>Drag to adjust the ${edge === 's' ? 'start' : 'end'} time</title></circle>`);
    }
  }
  if (!mini && !list.length && !opt.draft) p.push(`<text class="empty-hint" x="${C}" y="${C - 92}" fill="${c.muted}">Tap the circle</text><text class="empty-hint" x="${C}" y="${C - 70}" fill="${c.muted}">to fill in your day</text>`);
  return p.join('');
}


function applyTheme(element, value) {
  const t = typeof value === 'string' ? themeById(value) : value || THEMES[0];
  const c = t.c;
  const vars = {
    '--ink': c.ink, '--muted': c.muted, '--line': c.line, '--accent': c.accent,
    '--accent-ink': c.accentInk, '--soft': c.soft, '--solid': c.solid,
    '--field': c.field, '--bg': c.bg, '--shadow': c.shadow,
  };
  for (const [key, color] of Object.entries(vars)) element.style.setProperty(key, color);
  element.style.backgroundImage = bgOf(t);
  element.classList.toggle('dark', Boolean(t.dark));
  element.dataset.theme = t.id;
  const body = element.ownerDocument?.body;
  if (body) {
    body.style.backgroundColor = c.bg;
    body.style.backgroundImage = bgOf(t);
  }
}

export {
  DAY, C, R, RING, HUB, STEP, CHAR_VB, rad, fx, P, degOf, PM, mod, esc, hhmm, endText, len, lum, mix,
  stk, SH, hex, tile, moonSvg, branch, THEMES, themeById, patternOf, bgOf,
  catEar, bunnyEar, bearEar, paw, dinoFoot, tuft, wings, feet, horn, mane, spikes, leafCrown, whale,
  scallop, around, crownBack, crownFront, headSvg, eyes, cheeks, disc, heartNose, catMouth, catWhiskers,
  face, faceIcon, tipSvg, colorMapFor, labelInk, wedgePath, shortName, hoursSvg, dialSvg, applyTheme,
};
