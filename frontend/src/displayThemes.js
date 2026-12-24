// Colour themes of a TV screen (chosen per saved screen at 📺 จอเรียกคิว, or in the screen's own ⚙ dialog).
// A theme only sets the colour variables of the page (style.css has the defaults); `swatch` = [background, accent, accent 2] for the picker.
const dark = (bg, bg2, panel, solid, accent, accent2, extra = {}) => ({
  '--bg': bg, '--bg-2': bg2, '--panel': panel, '--panel-solid': solid, '--accent': accent, '--accent-2': accent2,
  '--line': 'rgba(255, 255, 255, 0.12)', '--line-strong': 'rgba(255, 255, 255, 0.32)', '--text': '#f1f5f9', '--muted': '#94a3b8',
  '--glow-a': 'rgba(255, 255, 255, 0.05)', '--glow-b': 'rgba(255, 255, 255, 0.04)', '--tint': 'rgba(255, 255, 255, 0.04)',
  // buttons and boxes follow the theme too (else a light page keeps the dark app's dark buttons under its dark text)
  '--btn-bg': 'rgba(255, 255, 255, 0.08)', '--btn-hover': 'rgba(255, 255, 255, 0.16)', '--input-bg': 'rgba(0, 0, 0, 0.28)', ...extra
})
// a coloured theme paints the WHOLE page in its colour (not a near-black page with coloured numbers): the page's two glows take the accents, the lines and the
// small print are lightened so they stay readable on the colour
const tinted = (accent, accent2) => ({ '--glow-a': `color-mix(in srgb, ${accent2} 26%, transparent)`, '--glow-b': `color-mix(in srgb, ${accent} 22%, transparent)`, '--line': 'rgba(255, 255, 255, 0.18)', '--line-strong': 'rgba(255, 255, 255, 0.42)', '--text': '#ffffff', '--muted': '#c7d2e0', '--tint': 'rgba(255, 255, 255, 0.07)',
  // the default green / red are too dark on a coloured page (red 2.9:1 on green): lighter ones keep every message at 4.5:1 or more (WCAG AA)
  '--ok': '#6ee7b7', '--danger': '#fecaca', '--danger-text': '#fecaca' })
const light = (bg, bg2, accent, accent2, extra = {}) => ({
  '--bg': bg, '--bg-2': bg2, '--panel': 'rgba(255, 255, 255, 0.9)', '--panel-solid': '#ffffff', '--accent': accent, '--accent-2': accent2,
  '--line': 'rgba(15, 40, 80, 0.14)', '--line-strong': 'rgba(15, 40, 80, 0.38)', '--text': '#0f2038', '--muted': '#546580',
  '--ok': '#047857', '--warn': '#b45309', '--danger': '#dc2626', '--on-accent': '#ffffff', '--glow-a': 'rgba(0, 0, 0, 0.02)', '--glow-b': 'rgba(0, 0, 0, 0.02)', '--tint': 'rgba(15, 40, 80, 0.05)', '--btn-bg': '#ffffff', '--btn-hover': '#eef3f9', '--input-bg': '#ffffff', ...extra
})

export const THEMES = [
  { id: 'dark', name: 'มืด · ฟ้า (เดิม)', swatch: ['#05080f', '#22d3ee', '#818cf8'], vars: {} },
  { id: 'light', name: 'สว่าง · ฟ้า', light: true, swatch: ['#f3f7fc', '#0369a1', '#4f46e5'], vars: light('#f3f7fc', '#e6eef8', '#0369a1', '#4f46e5') },
  { id: 'lightgreen', name: 'สว่าง · เขียว', light: true, swatch: ['#f2faf6', '#047857', '#0e7490'], vars: light('#f2faf6', '#e1f3ea', '#047857', '#0e7490') },
  { id: 'green', name: 'เขียวโรงพยาบาล', swatch: ['#064632', '#4ade80', '#5eead4'], vars: dark('#064632', '#0a5c42', 'rgba(3, 38, 27, 0.62)', '#053a2a', '#4ade80', '#5eead4', tinted('#4ade80', '#5eead4')) },
  { id: 'navygold', name: 'กรมท่า · ทอง', swatch: ['#0b1f5c', '#f5c542', '#fbbf24'], vars: dark('#0b1f5c', '#132c7a', 'rgba(6, 16, 52, 0.62)', '#0a1a4e', '#f5c542', '#fbbf24', tinted('#f5c542', '#fbbf24')) },
  { id: 'purple', name: 'ม่วง', swatch: ['#34126b', '#d8b4fe', '#f9a8d4'], vars: dark('#34126b', '#461a8a', 'rgba(28, 8, 60, 0.62)', '#2b0f5a', '#d8b4fe', '#f9a8d4', tinted('#d8b4fe', '#f9a8d4')) },
  { id: 'warm', name: 'ส้ม · อุ่น', swatch: ['#5a220c', '#fdba74', '#fda4af'], vars: dark('#5a220c', '#742e12', 'rgba(48, 16, 5, 0.62)', '#4b1c0a', '#fdba74', '#fda4af', tinted('#fdba74', '#fda4af')) },
  { id: 'ocean', name: 'ทะเล · เขียวน้ำเงิน', swatch: ['#07435a', '#5eead4', '#7dd3fc'], vars: dark('#07435a', '#0b5873', 'rgba(3, 36, 50, 0.62)', '#06384c', '#5eead4', '#7dd3fc', tinted('#5eead4', '#7dd3fc')) },
  { id: 'custom', name: '🎨 เลือกสีเอง', custom: true, swatch: [], vars: {} },
  // the Qdee looks (the choice page A / B / C / D / H): a whole look, not only colours; the accent is the hospital's colour (page เชื่อมต่อ AIA-GO)
  { id: 'qclean', look: 'clean', name: 'Qdee · ขาวสะอาด', light: true, swatch: ['#f2f6f8', '#0b6b8f', '#ffffff'], vars: { ...light('#f2f6f8', '#e6eef2', '#0b6b8f', '#0f2a3d'), '--panel': '#ffffff', '--text': '#0f2a3d', '--muted': '#4b6070', '--line': 'rgba(15, 42, 61, 0.12)', '--line-strong': 'rgba(15, 42, 61, 0.3)', '--tint': '#eef4f7' } },
  { id: 'qfilled', look: 'filled', name: 'Qdee · เลขที่เรียกบนสีโรงพยาบาล', light: true, swatch: ['#f6f7f5', '#0b6b8f', '#ffffff'], vars: { ...light('#f6f7f5', '#eceeea', '#0b6b8f', '#0f2a3d'), '--panel': '#ffffff', '--text': '#10231a', '--muted': '#4a5a52', '--tint': '#eef1ec' } },
  { id: 'qboard', look: 'board', name: 'Qdee · ป้ายสนามบิน (มืด)', swatch: ['#0d1117', '#ffd23f', '#f4f1ea'], vars: dark('#0d1117', '#12171f', '#161b22', '#161b22', '#ffd23f', '#f4f1ea', { '--text': '#f4f1ea', '--muted': '#c9c4b8', '--line': '#2a313b', '--line-strong': '#4a5362', '--tint': '#1c222b', '--on-accent': '#0d1117' }) },
  { id: 'qcream', look: 'cream', name: 'Qdee · กระดาษครีม', light: true, swatch: ['#f5efe3', '#0b6b8f', '#fffaf0'], vars: { ...light('#f5efe3', '#ece4d3', '#0b6b8f', '#13284a'), '--panel': '#fffaf0', '--text': '#13284a', '--muted': '#4d5a70', '--line': 'rgba(19, 40, 74, 0.14)', '--line-strong': 'rgba(19, 40, 74, 0.38)', '--tint': 'rgba(19, 40, 74, 0.05)' } },
  { id: 'qnight', look: 'night', name: 'Qdee · กรมท่ามืดนุ่มตา', swatch: ['#0c1820', '#5cc3e8', '#13232e'], vars: dark('#0c1820', '#12222d', '#13232e', '#13232e', '#5cc3e8', '#e7eff4', { '--text': '#e7eff4', '--muted': '#a3b5c1', '--line': 'rgba(231, 239, 244, 0.12)', '--line-strong': 'rgba(231, 239, 244, 0.3)', '--tint': 'rgba(231, 239, 244, 0.06)', '--on-accent': '#08202c' }) },
  { id: 'contrast', name: 'คอนทราสต์สูง (ดำ · เหลือง)', swatch: ['#000000', '#ffe600', '#ffffff'], vars: dark('#000000', '#0a0a0a', 'rgba(20, 20, 20, 0.9)', '#111111', '#ffe600', '#ffffff', { '--line': '#555555', '--line-strong': '#bbbbbb', '--text': '#ffffff', '--muted': '#d4d4d4' }) }
]
// "เลือกสีเอง": the staff pick the background and the two accent colours (#rrggbb). A dark background gets a dark page (light text), a light one a light page.
export const DEFAULT_COLORS = { bg: '#0b3d6b', accent: '#facc15', accent2: '#38bdf8' }
const HEX = /^#[0-9a-f]{6}$/i
export const cleanColors = (c) => ({ bg: HEX.test(c?.bg) ? c.bg : DEFAULT_COLORS.bg, accent: HEX.test(c?.accent) ? c.accent : DEFAULT_COLORS.accent, accent2: HEX.test(c?.accent2) ? c.accent2 : DEFAULT_COLORS.accent2 })
export function isLightColor (hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(String(hex).slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4
}
export function customTheme (colors) {
  const { bg, accent, accent2 } = cleanColors(colors)
  if (isLightColor(bg)) return { light: true, swatch: [bg, accent, accent2], vars: light(bg, `color-mix(in srgb, #000 6%, ${bg})`, accent, accent2) }
  return { light: false, swatch: [bg, accent, accent2], vars: dark(bg, `color-mix(in srgb, #fff 8%, ${bg})`, `color-mix(in srgb, #000 38%, ${bg})`, `color-mix(in srgb, #000 28%, ${bg})`, accent, accent2, tinted(accent, accent2)) }
}
export const THEME_IDS = THEMES.map(t => t.id)
export const normalizeTheme = (id) => (THEME_IDS.includes(id) ? id : 'dark')
// every variable any theme may set, so a change of theme can clear the old one
export const THEME_VARS = [...new Set([...THEMES.flatMap(t => Object.keys(t.vars)), ...Object.keys(customTheme().vars), ...Object.keys(customTheme({ bg: '#ffffff' }).vars)])]
