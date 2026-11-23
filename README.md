# Monitor Brightness (Stream Deck plugin)

Two keys, Brightness Up and Brightness Down, for the primary monitor's brightness over DDC/CI (VCP 0x10, dxva2 through koffi).

Put an Up and a Down key next to each other and they draw one shared fader, the same look as Volume Controller NEO's Adjust pairs (duotone, blue preset). A key without a partner draws its own small gauge. 100% reads "MAX". Hold a key to repeat: first step at 400 ms, then every 200 ms.

Settings (no property inspector, edit the profile manifest):

- `step`: percent per press, 1 to 50, default 5
- `duoPreset`: `blue`, `purple`, `orange`, `red`, or `custom` with `duoBg` and `duoAccent` as `#rrggbb`

The value is read again when the keys appear, at the start of each press (about 60 ms added) and 3 s after the PC wakes. There's no polling, because DDC/CI can't report a change and Windows has no brightness event for external monitors. Instead, the Automations scripts that set brightness (NightMode, MovieMode, Startup, monitor100) write `%LOCALAPPDATA%\com.xenside.brightness\changed` after their last DDC call, and the plugin re-reads when that file changes. A new script that sets brightness needs the same line:

```bat
if exist "%LOCALAPPDATA%\com.xenside.brightness\" (echo %TIME%)>"%LOCALAPPDATA%\com.xenside.brightness\changed"
```

A change from the monitor's own menu shows on the next press or when the page is opened again. If the monitor doesn't answer, the keys are drawn at 45% opacity.

On the phone deck a finger can also drag along the fader. [DeckSliders](https://github.com/OpenDeckMobile/DeckSliders) sends the value under the finger to the named pipe `\\.\pipe\com.xenside.brightness` as `s <n>` lines, where n is 0–1000 of the monitor's range. The plugin applies it like a press, newest value first, so DDC still runs only in this process.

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

`node test.js <dir>` also writes sample key PNGs; `--ddc` reads (never writes) the monitor's current brightness.
