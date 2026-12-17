'use strict';
/* The SQUINT "monitor": the Squint Firefox extension's level, through its native host
 * (../squint/squint_bridge.exe) on \\.\pipe\squint. Same get/set/getPower shape as ddc.js. The host pushes the value on
 * connect and on every change (popup, Alt+D / Alt+[ / Alt+]), so nothing is polled. The level is the reduction,
 * 100 - ceiling %: 0 turns Squint off and 95 is its darkest ceiling (5 %). */

const net = require('net');

const PIPE = process.env.SQUINT_PIPE || '\\\\.\\pipe\\squint'; // override: test.js runs beside Firefox's host
// Squint's ceiling stays within 5..95 % (popup.js, background.js), so the level tops out at 95.
// ponytail: 1..4 (only with a step other than 5) land on 5 in Squint; the fader shows the sent value until the next push.
const MIN = 0, MAX = 95;

let sock = null, cur = null, lastSet = 0;
const waiters = [];
/** called with the new percent, or null when Firefox closed */
let onChange = () => {};

function connect() {
	if (sock) return;
	let lines = '';
	sock = net.connect(PIPE);
	sock.setEncoding('ascii');
	sock.on('data', (d) => {
		lines += d;
		let i;
		while ((i = lines.indexOf('\n')) >= 0) {
			const n = Number(lines.slice(0, i));
			lines = lines.slice(i + 1);
			if (!(n >= 0 && n <= 100)) continue;
			cur = n;
			waiters.splice(0).forEach((w) => w.resolve({ cur: n, max: 100 }));
			// our own drag comes back through storage a moment later, sometimes behind a newer value: skip it
			if (Date.now() - lastSet > 500) onChange(n);
		}
	});
	sock.on('error', () => {});
	sock.on('close', () => {
		sock = cur = null;
		const e = new Error('Squint is not running (Firefox closed, or the extension or its native host is missing)');
		waiters.splice(0).forEach((w) => w.reject(e));
		onChange(null);
	});
}

function get() {
	connect();
	if (cur != null) return Promise.resolve({ cur, max: 100 });
	return new Promise((resolve, reject) => {
		waiters.push({ resolve, reject });
		// connected but no value yet: the extension sends it as soon as it loads
		setTimeout(() => reject(new Error('Squint sent no value')), 2000);
	});
}

function set(_, v) {
	if (!sock) return Promise.reject(new Error('Squint is not running'));
	lastSet = Date.now();
	sock.write(`s ${v}\n`);
	return Promise.resolve();
}

module.exports = { get, set, getPower: () => Promise.resolve(null), connect, MIN, MAX, set onChange(f) { onChange = f; } };
