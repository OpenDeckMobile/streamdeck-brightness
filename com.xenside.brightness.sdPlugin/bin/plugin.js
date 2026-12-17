'use strict';
/* Monitor Brightness: Up/Down keys for a monitor's brightness over DDC/CI, and a Power key that turns it off and on.
 * Raw Stream Deck SDK v2 socket, as in Foreground Boost. An Up and a Down key next to each other draw
 * one shared fader (Volume Controller NEO's Adjust-pair look); a lone key draws its own small gauge.
 * settings.monitor picks the monitor by hardware id ("GSM5C7D"); without it, the primary one.
 * monitor "SQUINT" is the Squint Firefox extension's level (reduction, 0 = off) instead of a monitor (lib/squint.js). */

const fs = require('fs');
const net = require('net');
const path = require('path');
const WebSocket = require('ws');
const ddc = require('./lib/ddc');
const squint = require('./lib/squint');
const { pairSvg, gaugeSvg, powerSvg, pairGeo, toPng } = require('./lib/keyimage');

const args = {};
for (let i = 2; i < process.argv.length - 1; i += 2) args[process.argv[i].replace(/^-+/, '')] = process.argv[i + 1];

const sd = new WebSocket('ws://127.0.0.1:' + args.port);
const send = (o) => sd.readyState === WebSocket.OPEN && sd.send(JSON.stringify(o));
const log = (m) => send({ event: 'logMessage', payload: { message: 'brightness: ' + m } });

/** context -> { context, device, col, row, sign (0 = power key), monitor, settings, svg, down, repeated, timer } */
const keys = new Map();
/** monitor ('' = primary) -> monitor state.
 * cur: shown value (moves at once on a press); written: last value the monitor accepted; power: true/false/null. */
const mons = new Map();
const monOf = (monitor) => {
	if (!mons.has(monitor)) mons.set(monitor, { monitor, cur: null, max: 100, live: false, written: null, want: null, writing: false, presses: 0, reading: null, power: null });
	return mons.get(monitor);
};
const io = (monitor) => (monitor === 'SQUINT' ? squint : ddc);
/** the values a key or drag can reach: Squint's level is 0..95 */
const range = (m) => (m.monitor === 'SQUINT' ? [squint.MIN, squint.MAX] : [0, m.max]);
const monitorOf = (settings) => (typeof settings.monitor === 'string' ? settings.monitor.trim().toUpperCase() : '');

const stepOf = (k) => {
	const n = Number(k.settings.step);
	return n >= 1 && n <= 50 ? n : 5;
};

function render() {
	const all = [...keys.values()], faders = all.filter((k) => k.sign);
	for (const k of all) {
		const m = monOf(k.monitor), s = k.settings;
		let svg;
		if (!k.sign) svg = powerSvg(m.power !== false, m.power != null, { s });
		else {
			// Squint at 0 is turned off: drawn like a muted app on Volume Controller NEO
			const level = m.cur == null ? 0 : m.cur / m.max, geo = pairGeo(k, faders), off = m.monitor === 'SQUINT' && m.cur === 0;
			svg = geo ? pairSvg(level, m.live, { ...geo, s, off }) : gaugeSvg(level, m.live, { s, off });
		}
		// the phone deck is slow to take images, so only send ones that changed
		if (svg === k.svg) continue;
		k.svg = svg;
		send({ event: 'setImage', context: k.context, payload: { image: toPng(svg), target: 0 } });
	}
}

// Brightness also changes outside the plugin (the Automations scene scripts, one of them on the key next to
// these, and the monitor's OSD), so it is read when the keys appear, at the start of each press, when a
// scene script signals (see watchSignal), and after the PC wakes. quiet: a failed read doesn't dim the keys.
// The power state is read with it: the scene scripts also turn the second monitor off and on.
function refresh(m, quiet) {
	if (m.reading) return m.reading;
	const presses = m.presses;
	m.reading = io(m.monitor).get(m.monitor)
		.then(({ cur, max }) => {
			m.max = max;
			m.live = true;
			// a press during the read already moved the value, so this reading is stale
			if (presses === m.presses && !m.writing) m.cur = m.written = Math.min(cur, max);
			return io(m.monitor).getPower(m.monitor).then((on) => (m.power = on), () => {});
		}, (e) => {
			if (!quiet) m.live = false;
			if (e.gone) m.power = false;
			log(`read ${m.monitor || 'primary'} failed: ${e.message}`);
		})
		.finally(() => {
			m.reading = null;
			render();
		});
	return m.reading;
}
const refreshAll = (quiet) => new Set([...keys.values()].map((k) => k.monitor)).forEach((d) => refresh(monOf(d), quiet));

// One write at a time, always the newest value: presses faster than DDC (~60 ms) skip the values in between.
async function flush(m) {
	if (m.writing) return;
	m.writing = true;
	try {
		while (m.want != null && m.want !== m.written) {
			const v = m.want;
			await io(m.monitor).set(m.monitor, v);
			m.written = v;
		}
		if (!m.live) {
			m.live = true;
			render();
		}
	} catch (e) {
		m.live = false;
		m.written = null;
		log(`write ${m.monitor || 'primary'} failed: ${e.message}`);
		render();
	} finally {
		m.writing = false;
	}
}

function press(k) {
	const m = monOf(k.monitor);
	clearTimeout(k.timer);
	if (m.cur == null) {
		refresh(m).then(() => m.cur != null && press(k));
		return;
	}
	const d = Math.max(1, Math.round((stepOf(k) * m.max) / 100)) * k.sign;
	const [lo, hi] = range(m);
	const v = Math.min(hi, Math.max(lo, m.cur + d));
	if (v !== m.cur) {
		m.cur = m.want = v;
		m.presses++;
		render();
		flush(m);
	}
	// hold to repeat, with the volume keys' timing; stops at the ends of the range
	if (k.down && v > lo && v < hi) k.timer = setTimeout(() => press(k), k.repeated ? 200 : ((k.repeated = true), 400));
}

// Off is D6 = settings.powerOff, default 4 = standby (see ddc.setPower); the LG needs 5. The XG2401 stays connected and answers DDC in standby, and the state
// is read again a few seconds after a change. A monitor that leaves Windows when off (the LG after D6 = 5 or its
// own button) can't be reached over DDC: its key then shows OFF and a press only logs.
// The state is read on every press: the scene scripts and the monitors' own buttons change it too.
async function togglePower(k) {
	const m = monOf(k.monitor);
	await ddc.getPower(m.monitor).then((on) => (m.power = on), (e) => e.gone && (m.power = false));
	const on = m.power === false;
	try {
		await ddc.setPower(m.monitor, on, Number(k.settings.powerOff) === 5 ? 5 : 4);
		m.power = on;
	} catch (e) {
		log(`power ${m.monitor || 'primary'} failed: ${e.message}`);
	}
	render();
	setTimeout(() => refresh(m, true), on ? 4000 : 1000);
}

function handle(msg) {
	const k = keys.get(msg.context);
	switch (msg.event) {
		case 'willAppear': {
			const c = (msg.payload && msg.payload.coordinates) || {}, settings = (msg.payload && msg.payload.settings) || {};
			const a = msg.action.split('.').pop();
			const key = { context: msg.context, device: msg.device, col: c.column, row: c.row, sign: a === 'up' ? 1 : a === 'down' ? -1 : 0, monitor: monitorOf(settings), settings };
			keys.set(msg.context, key);
			refresh(monOf(key.monitor)); // renders when the read is done
			break;
		}
		case 'willDisappear':
			if (!k) break;
			clearTimeout(k.timer);
			keys.delete(msg.context);
			// on a page switch the partner leaves right after; wait so it is not redrawn alone first
			setTimeout(render, 100);
			break;
		case 'didReceiveSettings':
			if (!k) break;
			k.settings = msg.payload.settings || {};
			k.monitor = monitorOf(k.settings);
			refresh(monOf(k.monitor));
			break;
		case 'keyDown': {
			if (!k) break;
			if (!k.sign) {
				togglePower(k);
				break;
			}
			const m = monOf(k.monitor);
			k.down = true;
			k.repeated = false;
			// step from the monitor's real value (+~60 ms), unless our own write is still going
			if (m.writing) press(k);
			else refresh(m).then(() => press(k));
			break;
		}
		case 'keyUp':
			if (!k) break;
			k.down = false;
			clearTimeout(k.timer);
			break;
		case 'systemDidWakeUp':
			// the monitor needs a moment after wake before it answers DDC
			setTimeout(refreshAll, 3000);
			break;
	}
}

// DDC/CI can't report changes and Windows has no brightness event for external monitors, so the scene
// scripts write a file in SIGNAL_DIR after their last DDC call and the plugin re-reads then. No polling,
// so an OSD change shows on the next press (which reads first) or when the page is opened again.
const SIGNAL_DIR = path.join(process.env.LOCALAPPDATA || '', 'com.xenside.brightness');
function watchSignal() {
	let t;
	try {
		fs.mkdirSync(SIGNAL_DIR, { recursive: true });
		fs.watch(SIGNAL_DIR, () => {
			// one write fires several events; also gives the monitor a moment after the script's write
			clearTimeout(t);
			t = setTimeout(() => refreshAll(true), 150);
		}).on('error', (e) => log('signal watch: ' + e.message));
	} catch (e) {
		log('signal watch: ' + e.message);
	}
}
watchSignal();

// Squint changed in Firefox (popup, Alt+[ / Alt+]), or Firefox closed (null)
squint.onChange = (n) => {
	const m = monOf('SQUINT');
	m.live = n != null;
	if (n != null && !m.writing) m.cur = m.written = n;
	render();
};

// DeckSliders turns a finger dragging along the fader on the phone deck into lines on this pipe: "s <n> [monitor]"
// sets that monitor's brightness (no monitor: the primary) to n/1000 of its range. It is applied here so DDC stays
// in this one process. Squint's native host sends "squint" when Firefox starts, so its keys connect without polling.
const PIPE = '\\\\.\\pipe\\com.xenside.brightness';

function dragTo(monitor, permille) {
	if (!Number.isFinite(permille)) return;
	const m = monOf(monitor);
	const [lo, hi] = range(m);
	const v = Math.min(hi, Math.max(lo, Math.round((Math.max(0, Math.min(1000, permille)) * m.max) / 1000)));
	if (v === m.cur) return;
	m.cur = m.want = v;
	m.presses++; // a read already under way is stale now
	render();
	flush(m);
}

function listenPipe() {
	const server = net.createServer((sock) => {
		let buf = '';
		sock.setEncoding('ascii');
		sock.on('data', (d) => {
			buf += d;
			// Values that arrived together: only the newest per monitor is drawn (each image costs the phone deck time).
			const last = new Map();
			let i;
			while ((i = buf.indexOf('\n')) >= 0) {
				const [cmd, n, monitor = ''] = buf.slice(0, i).trim().split(' ');
				buf = buf.slice(i + 1);
				if (cmd === 's') last.set(monitor.toUpperCase(), Number(n));
				else if (cmd === 'squint' && [...keys.values()].some((k) => k.monitor === 'SQUINT')) refresh(monOf('SQUINT'), true);
			}
			last.forEach((n, monitor) => dragTo(monitor, n));
			if (buf.length > 256) sock.destroy(); // no line is this long: not DeckSliders
		});
		sock.on('error', () => {});
	});
	server.on('error', (e) => log('pipe: ' + e.message));
	server.listen(PIPE);
}
listenPipe();

sd.on('open', () => send({ event: args.registerEvent, uuid: args.pluginUUID }));
sd.on('close', () => process.exit(0));
sd.on('message', (data) => {
	let msg;
	try {
		msg = JSON.parse(data);
	} catch {
		return;
	}
	try {
		handle(msg);
	} catch (e) {
		log(e.stack || e.message);
	}
});
process.on('uncaughtException', (e) => log('uncaught: ' + (e.stack || e.message)));
process.on('unhandledRejection', (e) => log('unhandled: ' + ((e && e.stack) || e)));
