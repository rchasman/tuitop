import { type ChildProcess, spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { type Frame, type Rect, text, truncate, widthOf } from "tui"
import { clamp } from "./format.ts"
import type { BrailleOverlay } from "./iso-system.ts"
import type { PixelClip, PixelSurface } from "./pixel.ts"
import { mixHex, type Palette, thermalCoreHex } from "./themes.ts"

export const AUDIO_WAVE_LEN = 96
export const AUDIO_BAND_COUNT = 32

export interface AudioFrame {
  readonly rmsL: number
  readonly rmsR: number
  readonly peakL: number
  readonly peakR: number
  readonly wave: readonly number[]
  readonly bands: readonly number[]
  readonly active: boolean
}

export function createSilentAudioFrame(): AudioFrame {
  return {
    rmsL: 0,
    rmsR: 0,
    peakL: 0,
    peakR: 0,
    wave: Array.from({ length: AUDIO_WAVE_LEN }, () => 0),
    bands: Array.from({ length: AUDIO_BAND_COUNT }, () => 0),
    active: false,
  }
}

/** Parses one CSV analysis line emitted by `tuitop-audio-tap`. */
export function parseAudioTapLine(line: string): AudioFrame | null {
  const trimmed = line.trim()
  if (trimmed.length === 0) {
    return null
  }
  const sections = trimmed.split("|")
  if (sections.length !== 3) {
    return null
  }
  const head = (sections[0] ?? "").split(",")
  if (head.length < 4) {
    return null
  }
  const rmsL = clamp(Number.parseFloat(head[0] ?? "0"), 0, 1)
  const rmsR = clamp(Number.parseFloat(head[1] ?? "0"), 0, 1)
  const peakL = clamp(Number.parseFloat(head[2] ?? "0"), 0, 1)
  const peakR = clamp(Number.parseFloat(head[3] ?? "0"), 0, 1)

  const waveRaw = (sections[1] ?? "").split(",")
  const wave: number[] = []
  for (let i = 0; i < AUDIO_WAVE_LEN; i++) {
    wave.push(clamp(Number.parseFloat(waveRaw[i] ?? "0"), -1, 1))
  }

  const bandsRaw = (sections[2] ?? "").split(",")
  const bands: number[] = []
  for (let i = 0; i < AUDIO_BAND_COUNT; i++) {
    bands.push(clamp(Number.parseFloat(bandsRaw[i] ?? "0"), 0, 1))
  }

  const active = rmsL > 0.004 || rmsR > 0.004 || peakL > 0.008 || peakR > 0.008
  return { rmsL, rmsR, peakL, peakR, wave, bands, active }
}

/** Generates a lively, musical synthesized waveform + spectrum for `--demo` or `SIM` mode. */
export function synthesizeDemoAudio(timeSec: number): AudioFrame {
  const bpm = 122
  const beatPhase = (timeSec * (bpm / 60)) % 1
  const kick = Math.exp(-beatPhase * 7.5)
  const snarePhase = (beatPhase + 0.5) % 1
  const snare = Math.exp(-snarePhase * 11) * 0.65
  const groove = 0.55 + 0.45 * Math.sin(timeSec * 1.4)

  const wave: number[] = []
  for (let i = 0; i < AUDIO_WAVE_LEN; i++) {
    const u = i / AUDIO_WAVE_LEN
    const bass = Math.sin(u * Math.PI * 4 + timeSec * 14) * (0.35 + kick * 0.45)
    const lead = Math.sin(u * Math.PI * 10 - timeSec * 22) * 0.24 * groove
    const air = Math.sin(u * Math.PI * 24 + timeSec * 37) * (0.08 + snare * 0.22)
    wave.push(clamp(bass + lead + air, -1, 1))
  }

  const bands: number[] = []
  for (let b = 0; b < AUDIO_BAND_COUNT; b++) {
    const norm = b / (AUDIO_BAND_COUNT - 1)
    const sub = Math.exp(-(((norm - 0.08) / 0.12) ** 2)) * (0.35 + kick * 0.62)
    const mid =
      Math.exp(-(((norm - (0.38 + 0.14 * Math.sin(timeSec * 1.9))) / 0.18) ** 2)) *
      (0.32 + 0.42 * groove)
    const high =
      Math.exp(-(((norm - 0.78) / 0.2) ** 2)) *
      (0.14 + snare * 0.58 + 0.12 * Math.sin(timeSec * 19 + b * 1.7))
    const val = clamp(sub + mid + high, 0.02, 0.98)
    bands.push(val)
  }

  const rmsL = clamp(0.32 + kick * 0.48 + 0.08 * Math.sin(timeSec * 3.1), 0, 1)
  const rmsR = clamp(0.3 + kick * 0.46 + 0.08 * Math.cos(timeSec * 2.7), 0, 1)
  return {
    rmsL,
    rmsR,
    peakL: clamp(rmsL * 1.15, 0, 1),
    peakR: clamp(rmsR * 1.15, 0, 1),
    wave,
    bands,
    active: true,
  }
}

function findAudioTapBinary(): string | null {
  const candidates: string[] = [
    join(dirname(process.execPath), "tuitop-audio-tap"),
    join(process.cwd(), "bin", "tuitop-audio-tap"),
    join(homedir(), ".local", "bin", "tuitop-audio-tap"),
  ]
  for (let i = 0; i < candidates.length; i++) {
    const p = candidates[i]
    if (p && existsSync(p)) {
      return p
    }
  }
  return null
}

export interface AudioTapClient {
  readonly setWanted: (wanted: boolean, simulated: boolean) => void
  readonly current: (timeSec: number, simulated: boolean) => AudioFrame
  readonly statusLabel: (simulated: boolean) => string
  readonly stop: () => void
}

export function createAudioTapClient(): AudioTapClient {
  let proc: ChildProcess | null = null
  let latest: AudioFrame = createSilentAudioFrame()
  let lastError = ""
  let buffer = ""
  let tapMissing = false

  const stop = () => {
    if (proc) {
      try {
        proc.kill("SIGTERM")
      } catch {
        // Ignore already-exited helper.
      }
      proc = null
    }
    buffer = ""
  }

  const start = () => {
    if (proc) {
      return
    }
    const bin = findAudioTapBinary()
    if (!bin) {
      tapMissing = true
      lastError = "tuitop-audio-tap not built"
      return
    }
    tapMissing = false
    lastError = ""
    const child = spawn(bin, [], { stdio: ["ignore", "pipe", "pipe"] })
    proc = child

    child.stdout.on("data", (chunk: Uint8Array) => {
      buffer += Buffer.from(chunk).toString("utf8")
      let nl = buffer.indexOf("\n")
      while (nl >= 0) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        const parsed = parseAudioTapLine(line)
        if (parsed) {
          latest = parsed
        }
        nl = buffer.indexOf("\n")
      }
    })

    child.stderr.on("data", (chunk: Uint8Array) => {
      const msg = Buffer.from(chunk).toString("utf8").trim()
      if (msg.length > 0) {
        lastError = msg
      }
    })

    child.on("exit", () => {
      if (proc === child) {
        proc = null
      }
    })
  }

  const setWanted = (wanted: boolean, simulated: boolean) => {
    if (!wanted || simulated) {
      stop()
      return
    }
    start()
  }

  const current = (timeSec: number, simulated: boolean): AudioFrame => {
    if (simulated) {
      return synthesizeDemoAudio(timeSec)
    }
    return latest
  }

  const statusLabel = (simulated: boolean): string => {
    if (simulated) {
      return "SYNTH DEMO"
    }
    if (tapMissing) {
      return "NO AUDIO TAP (press a for synth)"
    }
    if (lastError.length > 0 && !proc) {
      return "AUDIO PERMISSION NEEDED (press a for synth)"
    }
    return latest.active ? "LIVE SYS AUDIO" : "LISTENING · SILENT"
  }

  return { setWanted, current, statusLabel, stop }
}

export interface AudioVisualRenderer {
  readonly drawPixelsAndOverlay: (
    surface: PixelSurface,
    overlay: BrailleOverlay,
    rect: Rect,
    audio: AudioFrame,
    deltaMs: number,
    palette: Palette,
    bgHex: number,
  ) => void
  readonly drawText: (
    frame: Frame,
    rect: Rect,
    audio: AudioFrame,
    sourceText: string,
    palette: Palette,
    bgStyle: { readonly bg: Palette["panel"] },
  ) => void
}

export function createAudioVisualRenderer(): AudioVisualRenderer {
  const prevWave = new Float32Array(AUDIO_WAVE_LEN)
  const smoothBands = new Float32Array(AUDIO_BAND_COUNT)
  const peakCaps = new Float32Array(AUDIO_BAND_COUNT)

  const drawPixelsAndOverlay = (
    surface: PixelSurface,
    overlay: BrailleOverlay,
    rect: Rect,
    audio: AudioFrame,
    deltaMs: number,
    palette: Palette,
    bgHex: number,
  ) => {
    const left = rect.x + 2
    const width = rect.columns - 4
    const topPx = (rect.y + 3) * 2
    const bottomPx = (rect.y + rect.rows - 2) * 2
    const totalH = bottomPx - topPx
    if (width < 16 || totalH < 10) {
      return
    }

    const dt = clamp(deltaMs / 1000, 0.008, 0.06)
    const scopeH = Math.max(6, Math.floor(totalH * 0.54))
    const specTop = topPx + scopeH + 2
    const specH = Math.max(4, bottomPx - specTop)
    const midY = topPx + scopeH * 0.5
    const ampScale = scopeH * 0.44

    const clip: PixelClip = {
      left,
      top: topPx,
      right: left + width,
      bottom: bottomPx,
    }

    // 1. Subtle oscilloscope zero-line graticule.
    for (let x = left; x < left + width; x += 2) {
      surface.dot(x, Math.round(midY), palette.gridHex, 0.85)
    }

    // 2. Smooth harmonic glow fill + ghost phosphor trail + razor-sharp 2x4 Braille live waveform.
    const energy = clamp(Math.max(audio.rmsL, audio.rmsR), 0, 1)
    const waveHex = energy > 0.55 ? thermalCoreHex(energy, palette) : palette.netRxHex
    const ghostHex = mixHex(bgHex, palette.violetHex, 0.55)
    const traceHex = mixHex(waveHex, palette.whiteHex, 0.5)

    let prevLiveY = midY
    let prevGhostY = midY
    let peakX = left + Math.floor(width / 2)
    let peakY = midY
    let maxAbs = 0

    for (let x = 0; x < width; x++) {
      const idxF = (x / Math.max(1, width - 1)) * (AUDIO_WAVE_LEN - 1)
      const i0 = Math.floor(idxF)
      const frac = idxF - i0
      const w0 = audio.wave[i0] ?? 0
      const w1 = audio.wave[Math.min(AUDIO_WAVE_LEN - 1, i0 + 1)] ?? w0
      const sample = w0 + (w1 - w0) * frac

      const g0 = prevWave[i0] ?? 0
      const g1 = prevWave[Math.min(AUDIO_WAVE_LEN - 1, i0 + 1)] ?? g0
      const ghost = g0 + (g1 - g0) * frac

      const y = clamp(midY - sample * ampScale, topPx + 0.5, topPx + scopeH - 0.5)
      const gy = clamp(midY - ghost * ampScale, topPx + 0.5, topPx + scopeH - 0.5)

      if (Math.abs(sample) > maxAbs) {
        maxAbs = Math.abs(sample)
        peakX = left + x
        peakY = y
      }

      // Luminous Bayer-dithered harmonic ribbon between waveform and zero-line.
      const fillTop = Math.min(midY, y)
      const fillBot = Math.max(midY, y)
      const span = Math.max(0.5, fillBot - fillTop)
      for (let py = Math.floor(fillTop); py <= Math.ceil(fillBot); py++) {
        if (py < topPx || py >= topPx + scopeH) {
          continue
        }
        const distFromEdge = Math.abs(py + 0.5 - y)
        const alpha = 0.14 + 0.42 * Math.exp(-distFromEdge / Math.max(1.2, span * 0.45))
        surface.dot(left + x, py, waveHex, alpha * (0.35 + energy * 0.65))
      }

      if (x > 0) {
        if (energy > 0.02) {
          overlay.lineFromPx(left + x - 1, prevGhostY, left + x, gy, ghostHex, 2)
        }
        overlay.lineFromPx(left + x - 1, prevLiveY, left + x, y, traceHex, 5)
      }
      prevLiveY = y
      prevGhostY = gy
    }

    if (maxAbs > 0.15) {
      surface.glow(peakX, peakY, 4.5, waveHex, clamp(maxAbs * 0.75, 0.2, 0.75), clip)
    }

    // Store smoothed ghost waveform for next frame's phosphor persistence.
    for (let i = 0; i < AUDIO_WAVE_LEN; i++) {
      const target = audio.wave[i] ?? 0
      prevWave[i] = (prevWave[i] ?? 0) * 0.62 + target * 0.38
    }

    // 3. 32-Band Bayer-dithered FFT spectrum analyzer with gravity peak-hold caps.
    const barGap = width >= AUDIO_BAND_COUNT * 2 ? 1 : 0
    const totalGaps = barGap * (AUDIO_BAND_COUNT - 1)
    const barW = Math.max(1, Math.floor((width - totalGaps) / AUDIO_BAND_COUNT))
    const usedW = AUDIO_BAND_COUNT * barW + totalGaps
    const specLeft = left + Math.floor((width - usedW) / 2)

    for (let b = 0; b < AUDIO_BAND_COUNT; b++) {
      const target = clamp(audio.bands[b] ?? 0, 0, 1)
      const cur = smoothBands[b] ?? 0
      const next = target > cur ? cur + (target - cur) * Math.min(1, dt * 22) : Math.max(0, cur - dt * 2.4)
      smoothBands[b] = next

      const prevCap = peakCaps[b] ?? 0
      const nextCap = next >= prevCap ? next : Math.max(0, prevCap - dt * 0.65)
      peakCaps[b] = nextCap

      const bx = specLeft + b * (barW + barGap)
      const barPxH = Math.round(next * (specH - 1))
      for (let h = 0; h < barPxH; h++) {
        const py = bottomPx - 1 - h
        const elev = h / Math.max(1, specH - 1)
        const c = thermalCoreHex(clamp(0.18 + elev * 0.85, 0, 1), palette)
        for (let dx = 0; dx < barW; dx++) {
          surface.dotSmooth(bx + dx, py, c)
        }
      }

      // Floating glowing peak-hold cap.
      if (nextCap > 0.04) {
        const capY = clamp(bottomPx - 1 - Math.round(nextCap * (specH - 1)), specTop, bottomPx - 1)
        const capColor = mixHex(thermalCoreHex(nextCap, palette), palette.whiteHex, 0.55)
        for (let dx = 0; dx < barW; dx++) {
          surface.dot(bx + dx, capY, capColor, 0.95)
        }
      }
    }
  }

  const drawText = (
    frame: Frame,
    rect: Rect,
    audio: AudioFrame,
    sourceText: string,
    palette: Palette,
    bgStyle: { readonly bg: Palette["panel"] },
  ) => {
    const db = 20 * Math.log10(Math.max(Math.max(audio.rmsL, audio.rmsR), 0.001))
    const dbLabel = audio.active ? `${db.toFixed(1)} dB` : "-inf dB"
    const vuW = 8
    const meter = (v: number) => {
      const filled = Math.round(clamp(v, 0, 1) * vuW)
      return `${"█".repeat(filled)}${"░".repeat(vuW - filled)}`
    }
    const footerY = rect.y + rect.rows - 2
    if (footerY <= rect.y + 2) {
      return
    }
    const leftStr = `L ${meter(audio.rmsL)}  R ${meter(audio.rmsR)}  ${dbLabel}`
    const rightStr = `${sourceText} · a: source`
    const maxLeft = Math.max(8, rect.columns - widthOf(rightStr) - 6)
    text(
      frame,
      rect.x + 2,
      footerY,
      truncate(leftStr, maxLeft),
      { fg: audio.active ? palette.netRx : palette.faint, bg: bgStyle.bg },
      rect,
    )
    const rx = Math.max(rect.x + 2, rect.x + rect.columns - widthOf(rightStr) - 2)
    text(
      frame,
      rx,
      footerY,
      truncate(rightStr, rect.columns - 4),
      { fg: palette.muted, bg: bgStyle.bg },
      rect,
    )
  }

  return { drawPixelsAndOverlay, drawText }
}
