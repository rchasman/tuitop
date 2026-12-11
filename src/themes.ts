import { type Color, defaultTheme, type StyleInput, type Theme } from "tui"

export interface Palette {
  readonly name: string
  readonly bg: Color
  readonly panel: Color
  readonly overlay: Color
  readonly bgHex: number
  readonly panelHex: number
  readonly overlayHex: number
  readonly gridHex: number
  readonly fg: Color
  readonly muted: Color
  readonly subtle: Color
  readonly border: Color
  readonly focusBorder: Color
  readonly accent: Color
  readonly accentBg: Color
  readonly accentFg: Color
  readonly rowSelectedBg: Color
  readonly rowSelectedFg: Color
  readonly low: Color
  readonly mid: Color
  readonly high: Color
  readonly lowHex: number
  readonly midHex: number
  readonly highHex: number
  readonly memApp: Color
  readonly memWired: Color
  readonly memCompressed: Color
  readonly memCached: Color
  readonly netRx: Color
  readonly netTx: Color
  readonly netRxHex: number
  readonly netTxHex: number
  readonly disk: Color
  readonly surfaceBg: StyleInput
  readonly surfacePanel: StyleInput
  readonly surfaceOverlay: StyleInput
  readonly theme: Theme
}

interface PaletteSpec {
  readonly name: string
  readonly bg: Color
  readonly bgHex: number
  readonly panel: Color
  readonly panelHex: number
  readonly overlay: Color
  readonly overlayHex: number
  readonly gridHex: number
  readonly fg: Color
  readonly muted: Color
  readonly subtle: Color
  readonly border: Color
  readonly focusBorder: Color
  readonly accent: Color
  readonly accentBg: Color
  readonly accentFg: Color
  readonly rowSelectedBg: Color
  readonly rowSelectedFg: Color
  readonly low: Color
  readonly mid: Color
  readonly high: Color
  readonly lowHex: number
  readonly midHex: number
  readonly highHex: number
  readonly memApp: Color
  readonly memWired: Color
  readonly memCompressed: Color
  readonly memCached: Color
  readonly netRx: Color
  readonly netTx: Color
  readonly netRxHex: number
  readonly netTxHex: number
  readonly disk: Color
}

function makePalette(spec: PaletteSpec): Palette {
  const surfaceBg: StyleInput = { bg: spec.bg, fg: spec.fg }
  const surfacePanel: StyleInput = { bg: spec.panel, fg: spec.fg }
  const surfaceOverlay: StyleInput = { bg: spec.overlay, fg: spec.fg }

  const theme: Theme = {
    ...defaultTheme,
    primary: { fg: spec.accent, bold: true },
    success: { fg: spec.low, bold: true },
    warning: { fg: spec.mid, bold: true },
    destructive: { fg: spec.high, bold: true },
    info: { fg: spec.netRx },
    muted: { fg: spec.muted, bg: spec.panel },
    heading: { fg: spec.fg, bg: spec.panel, bold: true },
    border: { fg: spec.border, bg: spec.panel },
    focusBorder: { fg: spec.focusBorder, bg: spec.panel },
    highlight: { bg: spec.rowSelectedBg, fg: spec.rowSelectedFg, bold: true },
    selection: { bg: spec.rowSelectedBg, fg: spec.rowSelectedFg },
    selected: { fg: spec.accent, bold: true },
    code: { fg: spec.accent },
    link: { fg: spec.netRx, underline: true },
    match: { fg: spec.mid, bold: true },
    surface: surfacePanel,
  }

  return {
    ...spec,
    surfaceBg,
    surfacePanel,
    surfaceOverlay,
    theme,
  }
}

const OBSIDIAN_PALETTE: Palette = makePalette({
  name: "Obsidian",
  bg: "#090c10",
  bgHex: 0x090c10,
  panel: "#11161d",
  panelHex: 0x11161d,
  overlay: "#1b222c",
  overlayHex: 0x1b222c,
  gridHex: 0x222c38,
  fg: "#e6edf3",
  muted: "#7d8896",
  subtle: "#343f4d",
  border: "#26303d",
  focusBorder: "#58a6ff",
  accent: "#58a6ff",
  accentBg: "#1b3a5c",
  accentFg: "#e6edf3",
  rowSelectedBg: "#1d3550",
  rowSelectedFg: "#ffffff",
  low: "#3ecf8e",
  mid: "#e6a73c",
  high: "#f05d67",
  lowHex: 0x3ecf8e,
  midHex: 0xe6a73c,
  highHex: 0xf05d67,
  memApp: "#3ecf8e",
  memWired: "#e6a73c",
  memCompressed: "#a78bfa",
  memCached: "#58a6ff",
  netRx: "#38bdf8",
  netTx: "#a78bfa",
  netRxHex: 0x38bdf8,
  netTxHex: 0xa78bfa,
  disk: "#2dd4bf",
})

export const PALETTES: readonly Palette[] = [
  OBSIDIAN_PALETTE,
  makePalette({
    name: "Tokyo Night",
    bg: "#13141f",
    bgHex: 0x13141f,
    panel: "#1a1c2b",
    panelHex: 0x1a1c2b,
    overlay: "#24283b",
    overlayHex: 0x24283b,
    gridHex: 0x292e42,
    fg: "#c0caf5",
    muted: "#737aa2",
    subtle: "#3b4261",
    border: "#2f354d",
    focusBorder: "#7aa2f7",
    accent: "#7aa2f7",
    accentBg: "#283457",
    accentFg: "#e0e7ff",
    rowSelectedBg: "#2b3659",
    rowSelectedFg: "#ffffff",
    low: "#9ece6a",
    mid: "#e0af68",
    high: "#f7768e",
    lowHex: 0x9ece6a,
    midHex: 0xe0af68,
    highHex: 0xf7768e,
    memApp: "#9ece6a",
    memWired: "#e0af68",
    memCompressed: "#bb9af7",
    memCached: "#7dcfff",
    netRx: "#7dcfff",
    netTx: "#bb9af7",
    netRxHex: 0x7dcfff,
    netTxHex: 0xbb9af7,
    disk: "#73daca",
  }),
  makePalette({
    name: "Nord",
    bg: "#242933",
    bgHex: 0x242933,
    panel: "#2e3440",
    panelHex: 0x2e3440,
    overlay: "#3b4252",
    overlayHex: 0x3b4252,
    gridHex: 0x434c5e,
    fg: "#eceff4",
    muted: "#8f9bb0",
    subtle: "#4c566a",
    border: "#434c5e",
    focusBorder: "#88c0d0",
    accent: "#88c0d0",
    accentBg: "#3b5263",
    accentFg: "#eceff4",
    rowSelectedBg: "#3b5263",
    rowSelectedFg: "#ffffff",
    low: "#a3be8c",
    mid: "#ebcb8b",
    high: "#bf616a",
    lowHex: 0xa3be8c,
    midHex: 0xebcb8b,
    highHex: 0xbf616a,
    memApp: "#a3be8c",
    memWired: "#ebcb8b",
    memCompressed: "#b48ead",
    memCached: "#81a1c1",
    netRx: "#88c0d0",
    netTx: "#b48ead",
    netRxHex: 0x88c0d0,
    netTxHex: 0xb48ead,
    disk: "#8fbcbb",
  }),
  makePalette({
    name: "Daylight",
    bg: "#f3f5f8",
    bgHex: 0xf3f5f8,
    panel: "#ffffff",
    panelHex: 0xffffff,
    overlay: "#e8edf3",
    overlayHex: 0xe8edf3,
    gridHex: 0xd9e1ea,
    fg: "#17202b",
    muted: "#5b6878",
    subtle: "#cbd5e1",
    border: "#cfd8e3",
    focusBorder: "#0969da",
    accent: "#0969da",
    accentBg: "#dbeafe",
    accentFg: "#0f294a",
    rowSelectedBg: "#dbeafe",
    rowSelectedFg: "#0f172a",
    low: "#1a7f37",
    mid: "#9a6700",
    high: "#cf222e",
    lowHex: 0x1a7f37,
    midHex: 0x9a6700,
    highHex: 0xcf222e,
    memApp: "#1a7f37",
    memWired: "#9a6700",
    memCompressed: "#8250df",
    memCached: "#0969da",
    netRx: "#0969da",
    netTx: "#8250df",
    netRxHex: 0x0969da,
    netTxHex: 0x8250df,
    disk: "#0e7490",
  }),
]

export function getPalette(index: number): Palette {
  const safe = ((index % PALETTES.length) + PALETTES.length) % PALETTES.length
  return PALETTES[safe] ?? OBSIDIAN_PALETTE
}

export function findPaletteIndex(name: string): number {
  const lower = name.trim().toLowerCase()
  const idx = PALETTES.findIndex(
    (p) => p.name.toLowerCase() === lower || p.name.toLowerCase().replace(/\s+/g, "-") === lower,
  )
  return idx >= 0 ? idx : 0
}

export function loadColor(ratio: number, palette: Palette): Color {
  if (ratio >= 0.8) {
    return palette.high
  }
  if (ratio >= 0.5) {
    return palette.mid
  }
  return palette.low
}

function interpolateHex(a: number, b: number, t: number): number {
  const clamped = Math.max(0, Math.min(1, t))
  const ar = (a >> 16) & 0xff
  const ag = (a >> 8) & 0xff
  const ab = a & 0xff
  const br = (b >> 16) & 0xff
  const bg = (b >> 8) & 0xff
  const bb = b & 0xff
  const r = Math.round(ar + (br - ar) * clamped)
  const g = Math.round(ag + (bg - ag) * clamped)
  const bl = Math.round(ab + (bb - ab) * clamped)
  return (r << 16) | (g << 8) | bl
}

export function gradientLoadHex(ratio: number, palette: Palette): number {
  const r = Math.max(0, Math.min(1, ratio))
  if (r <= 0.5) {
    return interpolateHex(palette.lowHex, palette.midHex, r / 0.5)
  }
  return interpolateHex(palette.midHex, palette.highHex, (r - 0.5) / 0.5)
}
