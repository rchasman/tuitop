import { type Color, defaultTheme, type StyleInput, type Theme } from "tui"

export interface Palette {
  readonly name: string
  readonly isLight: boolean
  readonly bg: Color
  readonly panel: Color
  readonly raised: Color
  readonly overlay: Color
  readonly bgHex: number
  readonly panelHex: number
  readonly raisedHex: number
  readonly overlayHex: number
  readonly sheenHex: number
  readonly gridHex: number
  readonly fg: Color
  readonly fgHex: number
  readonly whiteHex: number
  readonly muted: Color
  readonly mutedHex: number
  readonly faint: Color
  readonly faintHex: number
  readonly subtle: Color
  readonly border: Color
  readonly focusBorder: Color
  readonly accent: Color
  readonly accentHex: number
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
  readonly cyanHex: number
  readonly violetHex: number
  readonly memApp: Color
  readonly memAppHex: number
  readonly memWired: Color
  readonly memWiredHex: number
  readonly memCompressed: Color
  readonly memCompressedHex: number
  readonly memCached: Color
  readonly memCachedHex: number
  readonly netRx: Color
  readonly netTx: Color
  readonly netRxHex: number
  readonly netTxHex: number
  readonly disk: Color
  readonly diskHex: number
  readonly surfaceBg: StyleInput
  readonly surfacePanel: StyleInput
  readonly surfaceRaised: StyleInput
  readonly surfaceOverlay: StyleInput
  readonly theme: Theme
}

interface PaletteSpec {
  readonly name: string
  readonly isLight: boolean
  readonly bg: Color
  readonly bgHex: number
  readonly panel: Color
  readonly panelHex: number
  readonly raised: Color
  readonly raisedHex: number
  readonly overlay: Color
  readonly overlayHex: number
  readonly sheenHex: number
  readonly gridHex: number
  readonly fg: Color
  readonly fgHex: number
  readonly whiteHex: number
  readonly muted: Color
  readonly mutedHex: number
  readonly faint: Color
  readonly faintHex: number
  readonly subtle: Color
  readonly border: Color
  readonly focusBorder: Color
  readonly accent: Color
  readonly accentHex: number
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
  readonly cyanHex: number
  readonly violetHex: number
  readonly memApp: Color
  readonly memAppHex: number
  readonly memWired: Color
  readonly memWiredHex: number
  readonly memCompressed: Color
  readonly memCompressedHex: number
  readonly memCached: Color
  readonly memCachedHex: number
  readonly netRx: Color
  readonly netTx: Color
  readonly netRxHex: number
  readonly netTxHex: number
  readonly disk: Color
  readonly diskHex: number
}

function makePalette(spec: PaletteSpec): Palette {
  const surfaceBg: StyleInput = { bg: spec.bg, fg: spec.fg }
  const surfacePanel: StyleInput = { bg: spec.panel, fg: spec.fg }
  const surfaceRaised: StyleInput = { bg: spec.raised, fg: spec.fg }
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
    surfaceRaised,
    surfaceOverlay,
    theme,
  }
}

const OBSIDIAN_PALETTE: Palette = makePalette({
  name: "Obsidian",
  isLight: false,
  bg: "#000000",
  bgHex: 0x000000,
  panel: "#0b0d12",
  panelHex: 0x0b0d12,
  raised: "#181d27",
  raisedHex: 0x181d27,
  overlay: "#151a24",
  overlayHex: 0x151a24,
  sheenHex: 0x1f2636,
  gridHex: 0x191f2b,
  fg: "#ededed",
  fgHex: 0xededed,
  whiteHex: 0xffffff,
  muted: "#95a0b3",
  mutedHex: 0x95a0b3,
  faint: "#586275",
  faintHex: 0x586275,
  subtle: "#262f40",
  border: "#1f2735",
  focusBorder: "#52a8ff",
  accent: "#52a8ff",
  accentHex: 0x52a8ff,
  accentBg: "#122a45",
  accentFg: "#e6f2ff",
  rowSelectedBg: "#172b45",
  rowSelectedFg: "#ffffff",
  low: "#3dd68c",
  mid: "#ffb224",
  high: "#ff5c6c",
  lowHex: 0x3dd68c,
  midHex: 0xffb224,
  highHex: 0xff5c6c,
  cyanHex: 0x0ac7b4,
  violetHex: 0xa78bfa,
  memApp: "#3dd68c",
  memAppHex: 0x3dd68c,
  memWired: "#ffb224",
  memWiredHex: 0xffb224,
  memCompressed: "#a78bfa",
  memCompressedHex: 0xa78bfa,
  memCached: "#52a8ff",
  memCachedHex: 0x52a8ff,
  netRx: "#0ac7b4",
  netTx: "#a78bfa",
  netRxHex: 0x0ac7b4,
  netTxHex: 0xa78bfa,
  disk: "#52a8ff",
  diskHex: 0x52a8ff,
})

export const PALETTES: readonly Palette[] = [
  OBSIDIAN_PALETTE,
  makePalette({
    name: "Tokyo Night",
    isLight: false,
    bg: "#0c0e17",
    bgHex: 0x0c0e17,
    panel: "#151828",
    panelHex: 0x151828,
    raised: "#222740",
    raisedHex: 0x222740,
    overlay: "#1e2236",
    overlayHex: 0x1e2236,
    sheenHex: 0x2b3152,
    gridHex: 0x22273e,
    fg: "#c8d3f5",
    fgHex: 0xc8d3f5,
    whiteHex: 0xffffff,
    muted: "#828bb8",
    mutedHex: 0x828bb8,
    faint: "#545c7e",
    faintHex: 0x545c7e,
    subtle: "#2f3554",
    border: "#282e4a",
    focusBorder: "#7aa2f7",
    accent: "#7aa2f7",
    accentHex: 0x7aa2f7,
    accentBg: "#243159",
    accentFg: "#e6eeff",
    rowSelectedBg: "#283457",
    rowSelectedFg: "#ffffff",
    low: "#9ece6a",
    mid: "#e0af68",
    high: "#f7768e",
    lowHex: 0x9ece6a,
    midHex: 0xe0af68,
    highHex: 0xf7768e,
    cyanHex: 0x7dcfff,
    violetHex: 0xbb9af7,
    memApp: "#9ece6a",
    memAppHex: 0x9ece6a,
    memWired: "#e0af68",
    memWiredHex: 0xe0af68,
    memCompressed: "#bb9af7",
    memCompressedHex: 0xbb9af7,
    memCached: "#7dcfff",
    memCachedHex: 0x7dcfff,
    netRx: "#7dcfff",
    netTx: "#bb9af7",
    netRxHex: 0x7dcfff,
    netTxHex: 0xbb9af7,
    disk: "#73daca",
    diskHex: 0x73daca,
  }),
  makePalette({
    name: "Nord",
    isLight: false,
    bg: "#1b2029",
    bgHex: 0x1b2029,
    panel: "#252b37",
    panelHex: 0x252b37,
    raised: "#353d4f",
    raisedHex: 0x353d4f,
    overlay: "#2e3545",
    overlayHex: 0x2e3545,
    sheenHex: 0x414b61,
    gridHex: 0x333b4d,
    fg: "#eceff4",
    fgHex: 0xeceff4,
    whiteHex: 0xffffff,
    muted: "#95a3ba",
    mutedHex: 0x95a3ba,
    faint: "#637089",
    faintHex: 0x637089,
    subtle: "#3e475c",
    border: "#384052",
    focusBorder: "#88c0d0",
    accent: "#88c0d0",
    accentHex: 0x88c0d0,
    accentBg: "#2e4657",
    accentFg: "#eceff4",
    rowSelectedBg: "#334b5c",
    rowSelectedFg: "#ffffff",
    low: "#a3be8c",
    mid: "#ebcb8b",
    high: "#bf616a",
    lowHex: 0xa3be8c,
    midHex: 0xebcb8b,
    highHex: 0xbf616a,
    cyanHex: 0x88c0d0,
    violetHex: 0xb48ead,
    memApp: "#a3be8c",
    memAppHex: 0xa3be8c,
    memWired: "#ebcb8b",
    memWiredHex: 0xebcb8b,
    memCompressed: "#b48ead",
    memCompressedHex: 0xb48ead,
    memCached: "#81a1c1",
    memCachedHex: 0x81a1c1,
    netRx: "#88c0d0",
    netTx: "#b48ead",
    netRxHex: 0x88c0d0,
    netTxHex: 0xb48ead,
    disk: "#8fbcbb",
    diskHex: 0x8fbcbb,
  }),
  makePalette({
    name: "Daylight",
    isLight: true,
    bg: "#e9edf3",
    bgHex: 0xe9edf3,
    panel: "#ffffff",
    panelHex: 0xffffff,
    raised: "#eef2f7",
    raisedHex: 0xeef2f7,
    overlay: "#f7f9fc",
    overlayHex: 0xf7f9fc,
    sheenHex: 0xdce4ee,
    gridHex: 0xe2e8f0,
    fg: "#111827",
    fgHex: 0x111827,
    whiteHex: 0x0f172a,
    muted: "#5b6778",
    mutedHex: 0x5b6778,
    faint: "#94a3b8",
    faintHex: 0x94a3b8,
    subtle: "#d7e0ea",
    border: "#d0d9e4",
    focusBorder: "#0969da",
    accent: "#0969da",
    accentHex: 0x0969da,
    accentBg: "#dbeafe",
    accentFg: "#0f294a",
    rowSelectedBg: "#dbeafe",
    rowSelectedFg: "#0f172a",
    low: "#1a7f37",
    mid: "#b45309",
    high: "#cf222e",
    lowHex: 0x1a7f37,
    midHex: 0xb45309,
    highHex: 0xcf222e,
    cyanHex: 0x0e7490,
    violetHex: 0x7c3aed,
    memApp: "#1a7f37",
    memAppHex: 0x1a7f37,
    memWired: "#b45309",
    memWiredHex: 0xb45309,
    memCompressed: "#7c3aed",
    memCompressedHex: 0x7c3aed,
    memCached: "#0969da",
    memCachedHex: 0x0969da,
    netRx: "#0e7490",
    netTx: "#7c3aed",
    netRxHex: 0x0e7490,
    netTxHex: 0x7c3aed,
    disk: "#0969da",
    diskHex: 0x0969da,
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

export function loadHex(ratio: number, palette: Palette): number {
  if (ratio >= 0.8) {
    return palette.highHex
  }
  if (ratio >= 0.5) {
    return palette.midHex
  }
  return palette.lowHex
}

export function mixHex(from: number, to: number, share: number): number {
  const s = share <= 0 ? 0 : share >= 1 ? 1 : share
  const r = (from >> 16) & 255
  const g = (from >> 8) & 255
  const b = from & 255
  return (
    (Math.round(r + (((to >> 16) & 255) - r) * s) << 16) |
    (Math.round(g + (((to >> 8) & 255) - g) * s) << 8) |
    Math.round(b + ((to & 255) - b) * s)
  )
}

/** Smooth 4-stop thermal color ramp for silicon die cores (calm slate -> cyan -> emerald -> amber -> coral). */
export function thermalCoreHex(ratio: number, palette: Palette): number {
  const r = Math.max(0, Math.min(1, ratio))
  const idleBase = palette.isLight ? 0xdbe3ee : mixHex(palette.panelHex, palette.accentHex, 0.12)
  if (r < 0.25) {
    return mixHex(idleBase, palette.cyanHex, (r / 0.25) * 0.65)
  }
  if (r < 0.55) {
    return mixHex(mixHex(idleBase, palette.cyanHex, 0.65), palette.lowHex, (r - 0.25) / 0.3)
  }
  if (r < 0.8) {
    return mixHex(palette.lowHex, palette.midHex, (r - 0.55) / 0.25)
  }
  return mixHex(palette.midHex, palette.highHex, (r - 0.8) / 0.2)
}
