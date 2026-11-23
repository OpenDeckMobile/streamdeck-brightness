'use strict';
/* Primary monitor brightness (VCP 0x10) over DDC/CI through dxva2. Each call takes ~60 ms on koffi's
 * worker thread, so the socket stays responsive; calls run one at a time because concurrent DDC
 * traffic collides on the monitor's I2C bus. */

const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const dxva2 = koffi.load('dxva2.dll');
koffi.struct('POINT', { x: 'long', y: 'long' });
// The physical handle is often 0, a valid value, so it is kept as a number (void* would read it as null).
koffi.struct('PHYSICAL_MONITOR', { h: 'intptr', desc: koffi.array('char16_t', 128, 'String') });
const MonitorFromPoint = user32.func('void* __stdcall MonitorFromPoint(POINT, uint32)');
const GetPhysicalMonitorsFromHMONITOR = dxva2.func('bool __stdcall GetPhysicalMonitorsFromHMONITOR(void*, uint32, _Out_ PHYSICAL_MONITOR*)');
const GetVCP = dxva2.func('bool __stdcall GetVCPFeatureAndVCPFeatureReply(intptr, uint8, void*, _Out_ uint32*, _Out_ uint32*)');
const SetVCP = dxva2.func('bool __stdcall SetVCPFeature(intptr, uint8, uint32)');
const DestroyPhysicalMonitor = dxva2.func('bool __stdcall DestroyPhysicalMonitor(intptr)');

const BRIGHTNESS = 0x10;
let handle = null;
let queue = Promise.resolve();

const callAsync = (fn, ...a) => new Promise((ok, ko) => fn.async(...a, (e, r) => (e ? ko(e) : ok(r))));

function monitor() {
	if (handle !== null) return handle;
	const pm = { h: -1 };
	// The primary monitor is the one at (0,0); 1 = MONITOR_DEFAULTTOPRIMARY.
	if (!GetPhysicalMonitorsFromHMONITOR(MonitorFromPoint({ x: 0, y: 0 }, 1), 1, pm) || pm.h < 0) throw new Error('no physical monitor');
	return (handle = pm.h);
}

function drop() {
	if (handle === null) return;
	try { DestroyPhysicalMonitor(handle); } catch {}
	handle = null;
}

// One call after the other. A failure drops the handle, so the next call reopens the monitor
// (it was power-cycled, or the display layout changed).
function run(fn) {
	const p = queue.then(async () => {
		try { return await fn(monitor()); } catch (e) { drop(); throw e; }
	});
	queue = p.catch(() => {});
	return p;
}

/** -> { cur, max } */
const get = () => run(async (h) => {
	const cur = [0], max = [0];
	if (!(await callAsync(GetVCP, h, BRIGHTNESS, null, cur, max))) throw new Error('GetVCPFeature failed');
	return { cur: cur[0], max: max[0] || 100 };
});

const set = (v) => run(async (h) => {
	if (!(await callAsync(SetVCP, h, BRIGHTNESS, v))) throw new Error('SetVCPFeature failed');
});

module.exports = { get, set };
