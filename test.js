'use strict';
// node test.js [outDir]   - pairing/rendering asserts; with outDir, also writes sample PNGs to look at.
// node test.js --ddc      - also reads (never writes) the primary monitor's brightness.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const lib = path.join(__dirname, 'com.xenside.brightness.sdPlugin', 'bin', 'lib');
const { pairSvg, gaugeSvg, powerSvg, pairGeo, toPng } = require(path.join(lib, 'keyimage'));

const up = { device: 'D', col: 4, row: 0, sign: 1 };
const down = { device: 'D', col: 4, row: 1, sign: -1 };

// vertical pair, Up on top
assert.deepStrictEqual(pairGeo(up, [up, down]), { orient: 'v', plusFirst: true, isPlus: true });
assert.deepStrictEqual(pairGeo(down, [up, down]), { orient: 'v', plusFirst: true, isPlus: false });
// horizontal pair, Down on the left
const l = { device: 'D', col: 1, row: 2, sign: -1 }, r = { device: 'D', col: 2, row: 2, sign: 1 };
assert.deepStrictEqual(pairGeo(r, [l, r]), { orient: 'h', plusFirst: false, isPlus: true });
// no partner: other deck, same sign, diagonal, or in a multi-action (no coordinates)
assert.strictEqual(pairGeo(up, [up, { ...down, device: 'E' }]), null);
assert.strictEqual(pairGeo(up, [up, { ...down, sign: 1 }]), null);
assert.strictEqual(pairGeo(up, [up, { ...down, col: 3 }]), null);
// keys for another monitor don't pair
assert.strictEqual(pairGeo({ ...up, monitor: 'A' }, [{ ...up, monitor: 'A' }, { ...down, monitor: 'B' }]), null);
assert.ok(pairGeo({ ...up, monitor: 'A' }, [{ ...up, monitor: 'A' }, { ...down, monitor: 'A' }]));
assert.strictEqual(pairGeo({ device: 'D', sign: 1 }, [{ device: 'D', sign: 1 }, { device: 'D', sign: -1 }]), null);

const s = { duoPreset: 'blue' };
const vUp = { orient: 'v', plusFirst: true, isPlus: true, s }, vDown = { ...vUp, isPlus: false };
// knob at the top end (y=32) at 100%, bottom end (y=256) at 0%; Down tile is shifted up by 144
assert.match(pairSvg(1, true, vUp), /<circle cx="24" cy="32"/);
assert.match(pairSvg(0, true, vUp), /<circle cx="24" cy="256"/);
assert.match(pairSvg(1, true, vDown), /translate\(0 -144\)/);
// 100% reads MAX, others a number; the value sits on the lower tile
assert.match(pairSvg(1, true, vDown), />MAX</);
assert.match(pairSvg(0.5, true, vDown), />50<tspan/);
assert.match(pairSvg(0.5, false, vDown), /opacity="0.45"/);
assert.match(gaugeSvg(0.85, true, { s }), />85<tspan/);
// custom theme blends; bad colours fall back to blue
assert.match(pairSvg(0.5, true, { ...vUp, s: { duoPreset: 'custom', duoBg: '#000000', duoAccent: '#ffffff' } }), /fill="#666666"/);
assert.match(pairSvg(0.5, true, { ...vUp, s: { duoPreset: 'custom', duoBg: 'red', duoAccent: '#ffffff' } }), /fill="#3b4c66"/);
// settings.name replaces "Monitor", escaped
assert.match(pairSvg(0.5, true, { ...vDown, s: { name: 'LG <1>' } }), />LG &#60;1&#62;</);
// power key: bright glyph and ON when on, dim glyph and OFF when off, faded while unknown
assert.match(powerSvg(true, true, { s: { name: 'LG' } }), /stroke="#67a4ff".*>LG ON</);
assert.match(powerSvg(false, true, { s }), /stroke="#4c70a3".*>Monitor OFF</);
assert.match(powerSvg(true, false, { s }), /opacity="0.45"/);
// rendered as PNG (resvg loads)
assert.ok(toPng(pairSvg(0.5, true, vUp)).startsWith('data:image/png;base64,'));

const out = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (out) {
	fs.mkdirSync(out, { recursive: true });
	const png = (name, svg) => fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(toPng(svg).split(',')[1], 'base64'));
	for (const v of [1, 0.85, 0.3, 0]) {
		png(`up_${v}`, pairSvg(v, true, vUp));
		png(`down_${v}`, pairSvg(v, true, vDown));
	}
	png('gauge_0.6', gaugeSvg(0.6, true, { s }));
	png('down_off', pairSvg(0.5, false, vDown));
	png('power_on', powerSvg(true, true, { s: { ...s, name: 'XG2401' } }));
	png('power_off', powerSvg(false, true, { s: { ...s, name: 'XG2401' } }));
	console.log('PNGs in', out);
}

(async () => {
	if (process.argv.includes('--ddc')) {
		const ddc = require(path.join(lib, 'ddc'));
		const t = Date.now();
		const [a, b] = await Promise.all([ddc.get(), ddc.get()]);
		assert.ok(a.max > 0 && a.cur <= a.max && b.cur === a.cur);
		console.log('ddc', a, Date.now() - t, 'ms for two queued reads');
	}
	console.log('ok');
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
