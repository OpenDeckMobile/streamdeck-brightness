'use strict';
/* Native messaging host squint_bridge: Firefox starts it when the Squint extension loads and it lives until Firefox
 * closes. It relays Squint's brightness ceiling between the extension (stdin/stdout, 4-byte length + JSON) and the
 * plugin (lines on \\.\pipe\squint): the host sends "<percent>" on connect and on every change, the plugin sends
 * "s <percent>". */

const net = require('net');

const PIPE = '\\\\.\\pipe\\squint';
const PLUGIN_PIPE = '\\\\.\\pipe\\com.xenside.brightness';
let ceiling = null; // percent
const clients = new Set();

function post(o) {
	const body = Buffer.from(JSON.stringify(o));
	const head = Buffer.alloc(4);
	head.writeUInt32LE(body.length);
	process.stdout.write(Buffer.concat([head, body]));
}

let buf = Buffer.alloc(0);
process.stdin.on('data', (d) => {
	buf = Buffer.concat([buf, d]);
	while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
		const n = buf.readUInt32LE(0);
		let msg;
		try {
			msg = JSON.parse(buf.subarray(4, 4 + n));
		} catch {}
		buf = buf.subarray(4 + n);
		if (msg && Number.isFinite(msg.ceiling)) {
			ceiling = Math.round(msg.ceiling * 100);
			for (const c of clients) c.write(ceiling + '\n');
		}
	}
});
process.stdin.on('end', () => process.exit(0)); // Firefox closed the port

const server = net.createServer((sock) => {
	clients.add(sock);
	if (ceiling != null) sock.write(ceiling + '\n');
	let lines = '';
	sock.setEncoding('ascii');
	sock.on('data', (d) => {
		lines += d;
		let i, last = null;
		while ((i = lines.indexOf('\n')) >= 0) {
			const [cmd, n] = lines.slice(0, i).trim().split(' ');
			lines = lines.slice(i + 1);
			if (cmd === 's' && Number.isFinite(Number(n))) last = Number(n);
		}
		// a drag sends a burst: only the newest value goes to every tab
		if (last != null) post({ ceiling: last / 100 });
		if (lines.length > 64) sock.destroy();
	});
	sock.on('error', () => {});
	sock.on('close', () => clients.delete(sock));
});
// a second Firefox profile's host finds the pipe taken: the first one keeps the deck
server.on('error', (e) => {
	process.stderr.write('squint_bridge: ' + e.message + '\n');
	process.exit(1);
});
server.listen(PIPE, () => {
	// tell a plugin that is already running to connect (it also connects when its keys appear)
	net.connect(PLUGIN_PIPE, function () {
		this.end('squint\n');
	}).on('error', () => {});
});
