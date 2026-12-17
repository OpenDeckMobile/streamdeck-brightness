'use strict';
/* Brightness key images. Same geometry, fonts and Duotone Essentials palette as Volume Controller NEO's
 * manual Adjust keys (neoPair for two adjacent keys, neoGauge for a lone key), with a sun glyph in place
 * of the app icon. Only palette colours and their blends are drawn: the phone deck (OpenDeck) detects
 * the pack palette and recolours it per column. */

const { Resvg } = require('@resvg/resvg-js');

const THEMES = {
	blue: { bg: '#3b4c66', sec: '#4c70a3', pri: '#67a4ff' },
	purple: { bg: '#4e3d66', sec: '#774ea3', pri: '#b367ff' },
	orange: { bg: '#6a5542', sec: '#a67b50', pri: '#ffb367' },
	red: { bg: '#623d46', sec: '#a14e5d', pri: '#ff6783' },
};
const isHex = (h) => /^#[0-9a-f]{6}$/i.test(h || '');
const mix = (a, b, t) => '#' + [1, 3, 5].map((i) => {
	const x = parseInt(a.slice(i, i + 2), 16), y = parseInt(b.slice(i, i + 2), 16);
	return Math.round(x + (y - x) * t).toString(16).padStart(2, '0');
}).join('');

/** settings: { duoPreset: blue|purple|orange|red|custom, duoBg, duoAccent }; off: red, like a muted app on Volume Controller NEO */
function theme(s = {}, off) {
	if (off) return THEMES.red;
	if (s.duoPreset === 'custom' && isHex(s.duoBg) && isHex(s.duoAccent)) return { bg: s.duoBg, sec: mix(s.duoBg, s.duoAccent, 0.4), pri: s.duoAccent };
	return THEMES[s.duoPreset] || THEMES.blue;
}

const FONT = 'font-family="Segoe UI, Arial, sans-serif" font-weight="700"';
const NAME = 'Monitor';
const esc = (t) => String(t || '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

// Sun in a 100-unit box: disc in the bright tone, rays in the secondary tone.
function sun(th, x, y, s) {
	let rays = '';
	for (let i = 0; i < 8; i++) {
		const c = Math.cos(i * Math.PI / 4), d = Math.sin(i * Math.PI / 4), p = (r) => `${(50 + r * c).toFixed(1)} ${(50 + r * d).toFixed(1)}`;
		rays += `M${p(32)}L${p(45)}`;
	}
	return `<g transform="translate(${x} ${y}) scale(${s / 100})"><path d="${rays}" stroke="${th.sec}" stroke-width="9" stroke-linecap="round"/><circle cx="50" cy="50" r="22" fill="${th.pri}"/></g>`;
}

// "100%" is too wide next to the fader, so full brightness reads "MAX" (as on the volume keys).
const pct = (th, x, y, size, p) => p >= 100
	? `<text x="${x}" y="${y}" text-anchor="middle" ${FONT} font-size="${Math.round(size * 0.8)}" fill="${th.pri}">MAX</text>`
	: `<text x="${x}" y="${y}" text-anchor="middle" ${FONT} font-size="${size}" fill="${th.pri}">${p}<tspan font-size="${Math.round(size * 0.55)}" fill="${th.pri}" dx="1">%</tspan></text>`;

// NEO's muted look: a slash through the glyph, "OFF" in place of the percentage
const slash = (th, cx, cy, r) => `<path d="M${cx - r} ${cy - r} L${cx + r} ${cy + r}" stroke="${th.bg}" stroke-width="16" stroke-linecap="round"/><path d="M${cx - r} ${cy - r} L${cx + r} ${cy + r}" stroke="${th.pri}" stroke-width="8" stroke-linecap="round"/>`;
const offText = (th, x, y, size) => `<text x="${x}" y="${y}" text-anchor="middle" ${FONT} font-size="${size}" fill="${th.pri}">OFF</text>`;

const svg = (th, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144"><rect width="144" height="144" fill="${th.bg}"/>${body}</svg>`;

const clamp01 = (v) => Math.min(1, Math.max(0, v || 0));

/** One tile of the two-key widget, drawn on a 144x288 (v) or 288x144 (h) canvas; each key shows its own window. */
function pairSvg(level, live, { orient, plusFirst, isPlus, s, off }) {
	const th = theme(s, off), v = orient === 'v', vol = clamp01(level),
		shift = 144 * (isPlus === plusFirst ? 0 : 1),
		// fader ends inset so the knob keeps a margin from the key edge at 0% / 100%
		A = 32, B = 256, hi = plusFirst ? A : B, lo = plusFirst ? B : A,
		k = Math.round(lo + (hi - lo) * vol), f0 = Math.min(lo, k), f1 = Math.max(lo, k),
		track = v
			? `<rect x="16" y="${A}" width="16" height="${B - A}" rx="8" fill="${th.sec}"/>${vol > 0 ? `<rect x="16" y="${f0}" width="16" height="${f1 - f0}" rx="8" fill="${th.pri}"/>` : ''}`
			: `<rect x="${A}" y="112" width="${B - A}" height="16" rx="8" fill="${th.sec}"/>${vol > 0 ? `<rect x="${f0}" y="112" width="${f1 - f0}" height="16" rx="8" fill="${th.pri}"/>` : ''}`,
		knob = `<circle cx="${v ? 24 : k}" cy="${v ? k : 120}" r="13" fill="${th.pri}" stroke="${th.bg}" stroke-width="4"/>`,
		ic = v ? { x: 49, y: 30, s: 78 } : { x: 30, y: 10, s: 86 },
		tx = v ? 88 : 216, ty = v ? 144 + 76 : 70,
		name = `<text x="${tx}" y="${ty + (v ? 26 : 28)}" text-anchor="middle" ${FONT} font-size="17" fill="${th.pri}">${esc(s && s.name) || NAME}</text>`;
	return svg(th, `<g transform="translate(${v ? 0 : -shift} ${v ? -shift : 0})"><g opacity="${live ? 1 : 0.45}">${track}${knob}${sun(th, ic.x, ic.y, ic.s)}${off ? slash(th, ic.x + ic.s / 2, ic.y + ic.s / 2, 32) + offText(th, tx, ty, 30) : pct(th, tx, ty, 44, Math.round(100 * vol))}${name}</g></g>`);
}

/** A key with no partner: its own small fader. */
function gaugeSvg(level, live, { s, off }) {
	const th = theme(s, off), vol = clamp01(level),
		TOP = 24, H = 104, X = 16, W = 16, fh = Math.round(H * vol), ky = TOP + H - fh;
	return svg(th, `<g opacity="${live ? 1 : 0.45}"><rect x="${X}" y="${TOP}" width="${W}" height="${H}" rx="8" fill="${th.sec}"/>`
		+ `${fh > 0 ? `<rect x="${X}" y="${ky}" width="${W}" height="${fh}" rx="8" fill="${th.pri}"/>` : ''}`
		+ `<circle cx="${X + W / 2}" cy="${Math.min(TOP + H - 8, Math.max(TOP + 8, ky))}" r="12" fill="${th.pri}" stroke="${th.bg}" stroke-width="4"/>`
		+ `${sun(th, 51, 14, 74)}${off ? slash(th, 88, 51, 28) + offText(th, 88, 128, 26) : pct(th, 88, 128, 36, Math.round(100 * vol))}</g>`);
}

/** A Power key: the power glyph bright when the monitor is on, dim when off; faded while the state is unknown. */
function powerSvg(on, known, { s }) {
	const th = theme(s), c = on ? th.pri : th.sec;
	return svg(th, `<g opacity="${known ? 1 : 0.45}"><path d="M54.4 37.4A30 30 0 1 0 89.6 37.4" fill="none" stroke="${c}" stroke-width="10" stroke-linecap="round"/>`
		+ `<path d="M72 24V58" stroke="${c}" stroke-width="10" stroke-linecap="round"/>`
		+ `<text x="72" y="124" text-anchor="middle" ${FONT} font-size="20" fill="${th.pri}">${esc(s && s.name) || NAME} ${on ? 'ON' : 'OFF'}</text></g>`);
}

/** key: { device, col, row, sign, monitor }. An adjacent key for the same monitor on the same deck with the opposite sign makes a pair. */
function pairGeo(key, all) {
	const o = all.find((x) => x.device === key.device && x.monitor === key.monitor && x.sign === -key.sign && Math.abs(x.col - key.col) + Math.abs(x.row - key.row) === 1);
	if (!o) return null;
	const plus = key.sign > 0 ? key : o, minus = key.sign > 0 ? o : key, v = plus.col === minus.col;
	return { orient: v ? 'v' : 'h', plusFirst: v ? plus.row < minus.row : plus.col < minus.col, isPlus: key.sign > 0 };
}

// Sent as PNG: Stream Deck rasterizing SVG held back key events from the phone deck (see Volume Controller NEO).
// Only Segoe UI Bold is used, so load just that file (loading every system font is slow).
const FONT_OPTS = { font: { loadSystemFonts: false, fontFiles: ['C:/Windows/Fonts/segoeuib.ttf'], defaultFontFamily: 'Segoe UI' } };
function toPng(s) {
	try {
		return 'data:image/png;base64,' + new Resvg(s, FONT_OPTS).render().asPng().toString('base64');
	} catch {
		return 'data:image/svg+xml;base64,' + Buffer.from(s).toString('base64');
	}
}

module.exports = { pairSvg, gaugeSvg, powerSvg, pairGeo, toPng };
