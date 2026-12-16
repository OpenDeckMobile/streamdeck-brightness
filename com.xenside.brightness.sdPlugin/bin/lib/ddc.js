'use strict';
/* Monitor brightness (VCP 0x10) and power (VCP 0xD6) over DDC/CI through dxva2. Each call takes ~60 ms on
 * koffi's worker thread, so the socket stays responsive; calls run one at a time because concurrent DDC
 * traffic collides on the I2C bus. A monitor is picked by its hardware id ("GSM5C7D"); none = the primary one. */

const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const dxva2 = koffi.load('dxva2.dll');
koffi.struct('POINT', { x: 'long', y: 'long' });
// The physical handle is often 0, a valid value, so it is kept as a number (void* would read it as null).
koffi.struct('PHYSICAL_MONITOR', { h: 'intptr', desc: koffi.array('char16_t', 128, 'String') });
// DISPLAY_DEVICEW and DEVMODEW as buffers: only cb (0), DeviceName (4), StateFlags (324), DeviceID (328) and
// dmSize (68), dmPosition (76, 80) are used.
const EnumDisplayDevicesW = user32.func('bool __stdcall EnumDisplayDevicesW(str16, uint32, _Inout_ uint8_t *, uint32)');
const EnumDisplaySettingsW = user32.func('bool __stdcall EnumDisplaySettingsW(str16, uint32, _Inout_ uint8_t *)');
const MonitorFromPoint = user32.func('void* __stdcall MonitorFromPoint(POINT, uint32)');
const GetPhysicalMonitorsFromHMONITOR = dxva2.func('bool __stdcall GetPhysicalMonitorsFromHMONITOR(void*, uint32, _Out_ PHYSICAL_MONITOR*)');
const GetVCP = dxva2.func('bool __stdcall GetVCPFeatureAndVCPFeatureReply(intptr, uint8, void*, _Out_ uint32*, _Out_ uint32*)');
const SetVCP = dxva2.func('bool __stdcall SetVCPFeature(intptr, uint8, uint32)');
const DestroyPhysicalMonitor = dxva2.func('bool __stdcall DestroyPhysicalMonitor(intptr)');

const BRIGHTNESS = 0x10, POWER = 0xd6;
let queue = Promise.resolve();

const callAsync = (fn, ...a) => new Promise((ok, ko) => fn.async(...a, (e, r) => (e ? ko(e) : ok(r))));

const wstr = (b, at, bytes) => b.toString('utf16le', at, at + bytes).replace(/\0[\s\S]*/, '');
const displayDevice = () => {
	const b = Buffer.alloc(840);
	b.writeUInt32LE(840, 0);
	return b;
};

/** The GDI name ("\\.\DISPLAY2") of the active display showing the monitor whose hardware id (the EDID's maker and
 * product code, "GSM5C7D") is [id]. GDI names are renumbered when a monitor drops out, ids are not. */
function gdiName(id) {
	for (let i = 0, ad = displayDevice(); EnumDisplayDevicesW(null, i, ad, 0); i++, ad = displayDevice()) {
		const name = wstr(ad, 4, 64);
		// DeviceID "MONITOR\GSM5C7D\{...}\0004"; 1 = DISPLAY_DEVICE_ACTIVE
		for (let j = 0, md = displayDevice(); EnumDisplayDevicesW(name, j, md, 0); j++, md = displayDevice())
			if (md.readUInt32LE(324) & 1 && wstr(md, 328, 256).split('\\')[1].toUpperCase() === id.toUpperCase()) return name;
	}
	return null;
}

function hmonitor(id) {
	// The primary monitor is the one at (0,0); 1 = MONITOR_DEFAULTTOPRIMARY.
	if (!id) return MonitorFromPoint({ x: 0, y: 0 }, 1);
	// The monitor at the display's top-left corner (0 = MONITOR_DEFAULTTONULL). EnumDisplayMonitors would need a
	// koffi callback, and GetMonitorInfoW after one made node crash on exit.
	const name = gdiName(id), dm = Buffer.alloc(220);
	dm.writeUInt16LE(220, 68);
	const hm = name && EnumDisplaySettingsW(name, 0xffffffff, dm) && MonitorFromPoint({ x: dm.readInt32LE(76), y: dm.readInt32LE(80) }, 0);
	if (!hm) throw Object.assign(new Error('monitor not connected: ' + id), { gone: true });
	return hm;
}

function physical(id) {
	const pm = { h: -1 };
	if (!GetPhysicalMonitorsFromHMONITOR(hmonitor(id), 1, pm) || pm.h < 0) throw new Error('no physical monitor');
	return pm.h;
}

// One call after the other, each on a freshly opened handle (~0.1 ms). The handle is an index into the system's
// physical monitor list: after a display change a cached one kept working but addressed the other monitor.
function run(id, fn) {
	const p = queue.then(async () => {
		const h = physical(id);
		try { return await fn(h); } finally { try { DestroyPhysicalMonitor(h); } catch {} }
	});
	queue = p.catch(() => {});
	return p;
}

const getVcp = (id, code) => run(id, async (h) => {
	const cur = [0], max = [0];
	if (!(await callAsync(GetVCP, h, code, null, cur, max))) throw new Error(`GetVCPFeature 0x${code.toString(16)} failed`);
	return { cur: cur[0], max: max[0] };
});

const setVcp = (id, code, v) => run(id, async (h) => {
	if (!(await callAsync(SetVCP, h, code, v))) throw new Error(`SetVCPFeature 0x${code.toString(16)} failed`);
});

/** -> { cur, max } */
const get = (id) => getVcp(id, BRIGHTNESS).then(({ cur, max }) => ({ cur, max: max || 100 }));
const set = (id, v) => setVcp(id, BRIGHTNESS, v);
/** -> true when on (D6 = 1; 2-5 are the standby/off states) */
const getPower = (id) => getVcp(id, POWER).then(({ cur }) => cur === 1);
// off: 4 = DPM off (standby), the only off value the LG 27GS95QE and the XG2401 list in their capabilities; the
// XG2401 sleeps on it, the LG ignores it. 5 = power off (ControlMyMonitor /TurnOff) turns the LG off, but it then
// drops off HDMI and USB until its own button. 1 = on.
const setPower = (id, on, off = 4) => setVcp(id, POWER, on ? 1 : off);

module.exports = { get, set, getPower, setPower, gdiName };
