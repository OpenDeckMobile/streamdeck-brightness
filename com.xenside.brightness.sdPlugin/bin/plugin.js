'use strict';
/* Monitor Brightness: Up/Down keys for the primary monitor's brightness over DDC/CI.
 * Raw Stream Deck SDK v2 socket, as in Foreground Boost. An Up and a Down key next to each other draw
 * one shared fader (Volume Controller NEO's Adjust-pair look); a lone key draws its own small gauge. */

const fs = require('fs');
const net = require('net');
const path = require('path');
const WebSocket = require('ws');
const ddc = require('./lib/ddc');
const { pairSvg, gaugeSvg, pairGeo, toPng } = require('./lib/keyimage');

const args = {};
for (let i = 2; i < process.argv.length - 1; i += 2) args[process.argv[i].replace(/^-+/, '')] = process.argv[i + 1];

const sd = new WebSocket('ws://127.0.0.1:' + args.port);
const send = (o) => sd.readyState === WebSocket.OPEN && sd.send(JSON.stringify(o));
const log = (m) => send({ event: 'logMessage', payload: { message: 'brightness: ' + m } });

/** context -> { context, device, col, row, sign, settings, svg, down, repeated, timer } */
const keys = new Map();
/** cur: shown value (moves at once on a press); written: last value the monitor accepted. */
const mon = { cur: null, max: 100, live: false, written: null, want: null, writing: false, presses: 0, reading: null };

const stepOf = (k) => {
	const n = Number(k.settings.step);
	return n >= 1 && n <= 50 ? n : 5;
};

function render() {
	const all = [...keys.values()];
	const level = mon.cur == null ? 0 : mon.cur / mon.max;
	for (const k of all) {
		const geo = pairGeo(k, all), s = k.settings;
		const svg = geo ? pairSvg(level, mon.live, { ...geo, s }) : gaugeSvg(level, mon.live, { s });
		// the phone deck is slow to take images, so only send ones that changed
		if (svg === k.svg) continue;
		k.svg = svg;
		send({ event: 'setImage', context: k.context, payload: { image: toPng(svg), target: 0 } });
	}
}

// Brightness also changes outside the plugin (the Automations scene scripts, one of them on the key next to
// these, and the monitor's OSD), so it is read when the keys appear, at the start of each press, when a
// scene script signals (see watchSignal), and after the PC wakes. quiet: a failed read doesn't dim the keys.
function refresh(quiet) {
	if (mon.reading) return mon.reading;
	const presses = mon.presses;
	mon.reading = ddc.get()
		.then(({ cur, max }) => {
			mon.max = max;
			mon.live = true;
			// a press during the read already moved the value, so this reading is stale
			if (presses === mon.presses && !mon.writing) mon.cur = mon.written = Math.min(cur, max);
		}, (e) => {
			if (!quiet) mon.live = false;
			log('read failed: ' + e.message);
		})
		.finally(() => {
			mon.reading = null;
			render();
		});
	return mon.reading;
}

// One write at a time, always the newest value: presses faster than DDC (~60 ms) skip the values in between.
async function flush() {
	if (mon.writing) return;
	mon.writing = true;
	try {
		while (mon.want != null && mon.want !== mon.written) {
			const v = mon.want;
			await ddc.set(v);
			mon.written = v;
		}
		if (!mon.live) {
			mon.live = true;
			render();
		}
	} catch (e) {
		mon.live = false;
		mon.written = null;
		log('write failed: ' + e.message);
		render();
	} finally {
		mon.writing = false;
	}
}

function press(k) {
	clearTimeout(k.timer);
	if (mon.cur == null) {
		refresh().then(() => mon.cur != null && press(k));
		return;
	}
	const d = Math.max(1, Math.round((stepOf(k) * mon.max) / 100)) * k.sign;
	const v = Math.min(mon.max, Math.max(0, mon.cur + d));
	if (v !== mon.cur) {
		mon.cur = mon.want = v;
		mon.presses++;
		render();
		flush();
	}
	// hold to repeat, with the volume keys' timing; stops at 0 and at max
	if (k.down && v > 0 && v < mon.max) k.timer = setTimeout(() => press(k), k.repeated ? 200 : ((k.repeated = true), 400));
}

function handle(msg) {
	const k = keys.get(msg.context);
	switch (msg.event) {
		case 'willAppear': {
			const c = (msg.payload && msg.payload.coordinates) || {};
			keys.set(msg.context, {
				context: msg.context,
				device: msg.device,
				col: c.column,
				row: c.row,
				sign: msg.action.endsWith('.up') ? 1 : -1,
				settings: (msg.payload && msg.payload.settings) || {},
			});
			refresh(); // renders when the read is done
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
			render();
			break;
		case 'keyDown':
			if (!k) break;
			k.down = true;
			k.repeated = false;
			// step from the monitor's real value (+~60 ms), unless our own write is still going
			if (mon.writing) press(k);
			else refresh().then(() => press(k));
			break;
		case 'keyUp':
			if (!k) break;
			k.down = false;
			clearTimeout(k.timer);
			break;
		case 'systemDidWakeUp':
			// the monitor needs a moment after wake before it answers DDC
			setTimeout(refresh, 3000);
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
			t = setTimeout(() => keys.size && refresh(true), 150);
		}).on('error', (e) => log('signal watch: ' + e.message));
	} catch (e) {
		log('signal watch: ' + e.message);
	}
}
watchSignal();

// DeckSliders turns a finger dragging along the fader on the phone deck into lines on this pipe: "s <n>" sets the
// brightness to n/1000 of the monitor's range. It is applied here so DDC stays in this one process.
const PIPE = '\\\\.\\pipe\\com.xenside.brightness';

function dragTo(permille) {
	if (!Number.isFinite(permille)) return;
	const v = Math.round((Math.max(0, Math.min(1000, permille)) * mon.max) / 1000);
	if (v === mon.cur) return;
	mon.cur = mon.want = v;
	mon.presses++; // a read already under way is stale now
	render();
	flush();
}

function listenPipe() {
	const server = net.createServer((sock) => {
		let buf = '';
		sock.setEncoding('ascii');
		sock.on('data', (d) => {
			buf += d;
			// Values that arrived together: only the newest is drawn (each image costs the phone deck time).
			let last = null, i;
			while ((i = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, i);
				buf = buf.slice(i + 1);
				if (line.startsWith('s ')) last = Number(line.slice(2));
			}
			if (last != null) dragTo(last);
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
