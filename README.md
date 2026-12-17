# Monitor Brightness (Stream Deck plugin)

Brightness Up and Brightness Down keys for a monitor's brightness over DDC/CI (VCP 0x10, dxva2 through koffi), and a Monitor Power key that turns it off and on (VCP 0xD6: 4 standby, 1 on). 4 is the only off value both monitors here list in their capabilities; 5, what ControlMyMonitor's /TurnOff sends, made the LG 27GS95QE drop off HDMI and USB until its power button was pressed.

Put an Up and a Down key next to each other and they draw one shared fader, the same look as Volume Controller NEO's Adjust pairs (duotone, blue preset). A key without a partner draws its own small gauge. 100% reads "MAX". Hold a key to repeat: first step at 400 ms, then every 200 ms.

Settings (no property inspector, edit the profile manifest):

- `monitor`: the monitor's hardware id, the EDID maker and product code in its device id (`MONITOR\GSM5C7D\...`, shown in Device Manager under the monitor's Hardware Ids). Default: the primary monitor. The id stays the same when Windows renumbers `\\.\DISPLAYn` because a monitor dropped out.
- `name`: label under the fader and on the Power key, default `Monitor`
- `step`: percent per press, 1 to 50, default 5
- `powerOff` (Power key): the D6 value that turns the monitor off, `4` (standby, default) or `5` (power off). The LG 27GS95QE ignores 4; with 5 it turns off but only its own button turns it back on.
- `duoPreset`: `blue`, `purple`, `orange`, `red`, or `custom` with `duoBg` and `duoAccent` as `#rrggbb`

The value is read again when the keys appear, at the start of each press (about 60 ms added) and 3 s after the PC wakes. There's no polling, because DDC/CI can't report a change and Windows has no brightness event for external monitors. Instead, the Automations scripts that set brightness (NightMode, MovieMode, Startup, monitor100) write `%LOCALAPPDATA%\com.xenside.brightness\changed` after their last DDC call, and the plugin re-reads when that file changes. A new script that sets brightness needs the same line:

```bat
if exist "%LOCALAPPDATA%\com.xenside.brightness\" (echo %TIME%)>"%LOCALAPPDATA%\com.xenside.brightness\changed"
```

A change from the monitor's own menu shows on the next press or when the page is opened again. If the monitor doesn't answer, the keys are drawn at 45% opacity.

The Power key reads the power state on every press, then flips it. A ViewSonic XG2401 stays connected and answers DDC in standby, so the key turns it back on. A monitor that leaves Windows when off (the LG 27GS95QE after D6 = 5 or its own button) can't be reached over DDC any more: its key shows OFF and only the monitor's button turns it back on.

On the phone deck a finger can also drag along the fader. [DeckSliders](https://github.com/OpenDeckMobile/DeckSliders) sends the value under the finger to the named pipe `\\.\pipe\com.xenside.brightness` as `s <n> <monitor>` lines, where n is 0–1000 of the monitor's range and `<monitor>` is the keys' `monitor` setting (left out for the primary monitor). The plugin applies it like a press, newest value first, so DDC still runs only in this process.

## Squint

`monitor: "SQUINT"` points the keys at the Squint Firefox extension (flashbang protection for videos) instead of a monitor, so the same Up/Down pair and phone-deck drag set it. The fader shows the reduction, 100 − Squint's brightness ceiling, from 0 to 95 %: 0 turns Squint off, and any other value turns it on in Adaptive mode. Squint's native messaging host `squint_bridge` (`bin/squint/squint_bridge.exe`, built from `squint-bridge/` with `cargo build --release`; started by Firefox and closed with it) relays the value. It sends the level to `\\.\pipe\squint` on connect and on every change, including ones from Squint's popup and Alt+D / Alt+[ / Alt+], and turns `s <level>` lines from the plugin into Squint settings. When it starts, it sends `squint` to the plugin's pipe, so visible Squint keys connect without polling. While Firefox is closed the keys are drawn at 45 % opacity.

Register the host once per user (path of the installed plugin):

```powershell
reg add "HKCU\Software\Mozilla\NativeMessagingHosts\squint_bridge" /ve /t REG_SZ /d "$env:APPDATA\Elgato\StreamDeck\Plugins\com.xenside.brightness.sdPlugin\bin\squint\squint_bridge.json" /f
```

The host runs on the system `node`.

## Install

Install the dependencies (koffi, ws and @resvg/resvg-js) once, then copy the plugin folder:

```powershell
cd com.xenside.brightness.sdPlugin\bin
npm ci
```

Close Stream Deck, copy `com.xenside.brightness.sdPlugin` into `%APPDATA%\Elgato\StreamDeck\Plugins\`, and start Stream Deck again.

## Test

```powershell
node test.js
```

`node test.js <dir>` also writes sample key PNGs; `--ddc` reads (never writes) the monitor's current brightness; `--squint` round-trips the Squint host with a fake extension, on a test pipe beside Firefox's.
