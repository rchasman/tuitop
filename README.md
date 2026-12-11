# tuitop

A native pixel-rendered, shader-lit terminal system monitor built in TypeScript with [Vercel Labs `tui`](https://github.com/vercel-labs/tui) and compiled to a standalone ~2.4 MB executable with [`scriptc`](https://github.com/vercel-labs/scriptc).

## Features

- **Pixel framebuffer UI**: Full-screen half-block pixel composition with 4x4 Bayer-dithered truecolor gradients, cut-corner obsidian cards with specular top highlights, and ambient radial glow lights running at 30 fps.
- **Four hero KPI cards**: 3x5 pixel numerals smoothly animated with `createTransition`, live glowing mini area curves for CPU and Memory, a multi-segment Memory ribbon (App, Wired, Compressed, Cached), an animated RX/TX network packet comet stream scaled by live throughput, and gradient Storage bars.
- **Interactive telemetry chart (`1` / `2` / `3` / `4`)**: Multi-layer Bayer-dithered curves (`CPU`, `Network I/O`, `Memory Pressure`) with 1/8th-cell anti-aliased ridges, a pulsing live edge beacon, and mouse-hover scrubbing with a floating tooltip, plus mode `4` for a **3D horizon-occluded Braille ridgeline** of live per-core CPU distribution.
- **Silicon Thermal Die & Braille Polar Radar (`d`)**: Toggle between a shader-illuminated silicon core wafer with ambient heat bleed and mouse hover inspection, and a high-resolution 2x4 **Braille 6-axis polar radar scope** (`CPU`, `MEM`, `RX`, `TX`, `DSK`, `LD`) with a live rotating sweep beam.
- **Ambient Telemetry Wall (`w`, then `b`)**: Full-screen reactive aurora/plasma shader driven by live CPU, memory, and network activity, or press `b` to switch to a full-screen **3D Braille topographic ridgeline**.
- **Interactive Processes card**: Sortable, filterable `ps` table with inline color-coded CPU heat bars, stable PID tracking across refreshes, per-application grouping (`g`), process inspector (`Enter`, `c` to copy command), and confirmed signal delivery (`k` for `SIGTERM`, `SIGKILL`, `SIGINT`).
- **Themes & accessibility**: Four built-in palettes (`Obsidian`, `Tokyo Night`, `Nord`, `Daylight`) cycled with `t`, responsive compact mode at `80x24`, automatic `NO_COLOR` support, `--demo`, and `--json` stdout output.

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

Run directly with Node:

```bash
npm run dev
npm run demo
```

Compile to a native executable (~2.4 MB, starts in ~2 ms) and install to `~/.local/bin/tuitop`:

```bash
npm run build
./bin/tuitop
npm run install:local
```

## CLI Options

```text
tuitop [options]

  --demo              Run with deterministic simulated telemetry
  --json              Sample once and write a JSON snapshot to stdout
  --interval <sec>    Refresh cadence in seconds (default: 1.0, range: 0.5-5.0)
  --theme <name>      Theme: obsidian, tokyo-night, nord, daylight
  -h, --help          Show help
```

## Keybindings

| Key | Action |
| --- | --- |
| `1` / `2` / `3` / `4` | Switch main chart (`CPU`, `Network I/O`, `Memory`, `3D Braille Ridgeline`) |
| `d` | Toggle right panel (`Silicon Thermal Die` / `Braille Polar Radar`) |
| `w` / `b` | Toggle ambient wall (`b` switches Aurora Shader / 3D Braille Ridgeline) |
| Mouse hover | Scrub main chart history and inspect Silicon Die core tiles |
| `Up` / `Down` / `PgUp` / `PgDn` / wheel | Move selection in process table |
| `/` | Filter processes by name, app, user, or PID |
| `s` | Cycle sort column (CPU, MEM, PID, NAME, TIME) |
| `c` / `m` / `p` / `n` | Sort directly by CPU, Memory, PID, or Name |
| `r` | Reverse sort order |
| `g` | Toggle grouping helper processes by application |
| `Enter` | Open process detail inspector (`c` copies command) |
| `k` | Open signal confirmation dialog (`1` SIGTERM, `2` SIGKILL, `3` SIGINT) |
| `Space` | Pause or resume live sampling |
| `+` / `-` | Decrease or increase sampling interval |
| `t` | Cycle color theme |
| `?` | Toggle keybinding help dialog |
| `Esc` | Clear active filter, exit wall mode, or close open dialog |
| `q` / `Ctrl+C` | Quit |

## Development

```bash
npm test          # Run parser, state, and createTestApp UI tests
npm run typecheck # Run TypeScript strict typecheck
npm run build     # Compile native binary to bin/tuitop
npm run check     # Run typecheck, tests, and native build
```

## Architecture

- `src/braille.ts`: Surface-preserving 2x4 Braille renderers for the 3D horizon-occluded per-core CPU ridgeline and 6-axis circular polar radar scope.
- `src/pixel.ts`: Bayer-dithered half-block pixel framebuffer, 1/8th-cell anti-aliased curves, radial glows, 3x5 pixel typography, Silicon Die thermal shader, packet-flow comets, and full-screen telemetry shader wall.
- `src/parsers.ts`: Pure, fixture-tested parsers for macOS (`vm_stat`, `sysctl`, `netstat`, `df`, `ps`) and Linux (`/proc/meminfo`, `/proc/net/dev`, `df`, `ps`).
- `src/collector.ts`: Async non-blocking system sampler and deterministic demo telemetry source.
- `src/state.ts`: Pure state transitions, filtering, sorting, app grouping, chart/wall modes, and stable PID tracking.
- `src/themes.ts`: Four curated color palettes and thermal color ramp helpers.
- `src/view.ts`: Responsive pixel-composited dashboard layout, mouse tooltips, and overlay dialogs using `tui`.
- `src/app.ts`: CLI flag parser, keyboard controller, 30 fps render loop, async sampling timer, and `runApp` bootstrap.
