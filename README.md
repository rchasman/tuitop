# tuitop

A native pixel-rendered, isometric 3D, and Braille-composited terminal system monitor built in TypeScript with [Vercel Labs `tui`](https://github.com/vercel-labs/tui) and compiled to a standalone ~2.5 MB executable with [`scriptc`](https://github.com/vercel-labs/scriptc).

![tuitop 3D Isometric System Topology and Hex Silicon Die](assets/iso-topology.png)

## Screenshots

| CPU Braille Spline & Hex Silicon Die (`1:CPU`) | 3D Braille Ridgeline & Polar Radar (`4:RIDGE` + `d`) |
| --- | --- |
| ![CPU Braille Spline and Hex Silicon Die](assets/cpu-silicon.png) | ![3D Braille Ridgeline and Braille Polar Radar](assets/ridge-radar.png) |

| Live Audio Oscilloscope & 32-Band Spectrum (`5:AUDIO`) | Network Spline & Processes Panel (`2:NET` + `v`, Tokyo Night) |
| --- | --- |
| ![Live Audio Oscilloscope and 32-Band Spectrum](assets/audio-spectrum.png) | ![Network Spline and Processes Panel in Tokyo Night theme](assets/processes-tokyo-night.png) |

| Ambient Telemetry Wall (`w`) | Daylight Theme (`--theme daylight`) |
| --- | --- |
| ![Ambient Telemetry Wall Aurora Plasma shader](assets/ambient-wall.png) | ![tuitop in Daylight light theme](assets/daylight-theme.png) |

## Features

- **Hybrid Pixel + 2x4 Braille compositor (`src/pixel.ts`, `src/iso-system.ts`)**: Full-screen half-block Bayer-dithered truecolor framebuffer with a 2x4 sub-pixel `BrailleOverlay` composited on top, inheriting the exact shaded background color under every cell at 30 fps.
- **Four animated hero KPI cards**: 3x5 pixel numerals smoothed with `createTransition`, Braille-contoured glowing mini curves for CPU and Memory, a multi-segment Memory ribbon (`App`, `Wired`, `Compressed`, `Cached`), live RX/TX network packet comets scaled by throughput, and gradient Storage bars.
- **Six interactive stage modes (`1` - `6`)**:
  - `1:CPU` / `2:NET` / `3:MEM` **Braille-contoured spline charts**: Glowing Bayer-dithered gradient area fills topped with crisp 2x4 Braille vector line contours, pulsing live edge beacon, and mouse-hover scrubbing with a floating tooltip.
  - `4:RIDGE` **3D Braille Ridgeline**: Horizon-occluded topographic landscape of live per-core CPU distribution with perspective depth shading and thermal peak colors.
  - `5:AUDIO` **Live Audio Waveform & 32-Band Spectrum**: Captures playing macOS system audio natively via CoreAudio Process Tap (`native/audio-tap.swift` -> `tuitop-audio-tap`, zero virtual audio driver required) and renders a dual-trace 2x4 Braille oscilloscope with phosphor ghost trail, 32-band Accelerate vDSP FFT spectrum with gravity peak-hold caps, and stereo VU meters (`a` toggles Live System Audio vs Synth Demo).
  - `6:ISO` **3D Isometric System Topology**: Clean sculptural Bayer-dithered 3D monoliths for CPU, multi-tier Memory, Storage, and dual RX/TX Network conduits on a minimal isometric frame with live 3D parabolic data-packet arcs.
- **Hexagonal Honeycomb Silicon Die & Braille Polar Radar (`d`)**: Every CPU core rendered as a clean gap-separated beveled hexagon packed in an offset honeycomb wafer with thermal bleed and exact hexagonal mouse-hover inspection; press `d` to switch to a circular 6-axis Braille Polar Radar (`CPU`, `MEM`, `RX`, `TX`, `DSK`, `LD`) with a rotating sweep beam.
- **Collapsible Processes panel (`v` / `Tab`)**: Starts in full-canvas visual telemetry mode with the hottest process shown in the footer. Press `v`, `Tab`, or `/` anytime (or launch with `--procs`) to open the sortable, filterable `ps` table with inline color-coded CPU heat bars, stable PID tracking, per-app grouping (`g`), detail inspector (`Enter`, `c` copies command), and confirmed signal delivery (`k`).
- **Ambient Telemetry Wall (`w`, then `b`)**: Smooth phase-integrated Aurora Plasma shader, full-screen 3D Braille topographic ridgeline, or full-screen Live Audio Waveform + 32-Band Spectrum visualizer.
- **Live resizing, themes & accessibility**: Live `TIOCGWINSZ` resize support on both Node.js and `scriptc` native builds across Wide, Medium, and Compact tiers, four themes (`Obsidian`, `Tokyo Night`, `Nord`, `Daylight`) cycled with `t`, `NO_COLOR`, `--demo`, and `--json`.

## Requirements

- Node.js 24+ (for running TypeScript directly or installing dependencies)
- `clang` and a linker (Xcode Command Line Tools on macOS, or `clang`/`lld` on Linux) for native builds with `scriptc`

## Quick Start

```bash
git clone https://github.com/rchasman/tuitop.git
cd tuitop
npm install
npm install-scripts approve scriptc
npm rebuild scriptc --ignore-scripts=false
```

Run directly with Node or compile and install the native executable (~2.5 MB, starts in ~2 ms):

```bash
npm run dev
npm run demo
npm run install:local
tuitop
```

## CLI Options

```text
tuitop [options]

  --demo              Run with deterministic simulated telemetry
  --json              Sample once and write a JSON snapshot to stdout
  --procs             Start with Processes table expanded (toggle anytime with v/Tab)
  --interval <sec>    Refresh cadence in seconds (default: 1.0, range: 0.5-5.0)
  --theme <name>      Theme: obsidian, tokyo-night, nord, daylight
  -h, --help          Show help
```

## Keybindings

| Key | Action |
| --- | --- |
| `1` - `6` | Switch main stage (`1:CPU`, `2:NET`, `3:MEM`, `4:RIDGE`, `5:AUDIO`, `6:ISO`) |
| `a` | Toggle audio source (`Live System Audio` / `Synth Demo`) |
| `d` | Toggle right panel (`Hex Silicon Die` / `Braille Polar Radar`) |
| `v` / `Tab` | Show or hide Processes panel |
| `w` / `b` | Toggle ambient wall (`b` cycles Aurora / 3D Braille Ridgeline / Live Audio) |
| Mouse hover | Scrub spline chart history and inspect Hex Silicon Die cores |
| `Up` / `Down` / `PgUp` / `PgDn` / wheel | Move selection in process table |
| `/` | Open Processes and filter by name, app, user, or PID |
| `s` / `c` / `m` / `p` / `n` / `r` | Cycle/choose sort column and reverse order |
| `g` | Toggle grouping helper processes by application |
| `Enter` / `k` | Open process detail inspector (`c` copies) / send signal with confirmation |
| `Space` / `+` / `-` | Pause sampling / adjust interval (`0.5s` to `5.0s`) |
| `t` / `?` / `Esc` / `q` | Cycle theme / toggle help / close or clear / quit |

## Development

```bash
npm test          # Run parser, state, and createTestApp UI tests
npm run typecheck # Run TypeScript strict typecheck
npm run build     # Compile native binary to bin/tuitop
npm run check     # Run typecheck, tests, and native build
```
