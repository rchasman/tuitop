const KIB = 1024
const MIB = KIB * 1024
const GIB = MIB * 1024
const TIB = GIB * 1024

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min
  }
  if (value < min) {
    return min
  }
  if (value > max) {
    return max
  }
  return value
}

export function formatBytes(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0)
  if (safe >= TIB) {
    return `${(safe / TIB).toFixed(2)} TiB`
  }
  if (safe >= GIB) {
    return `${(safe / GIB).toFixed(1)} GiB`
  }
  if (safe >= MIB) {
    return `${(safe / MIB).toFixed(1)} MiB`
  }
  if (safe >= KIB) {
    return `${(safe / KIB).toFixed(0)} KiB`
  }
  return `${Math.round(safe)} B`
}

export function formatBytesCompact(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0)
  if (safe >= TIB) {
    return `${(safe / TIB).toFixed(1)}T`
  }
  if (safe >= GIB) {
    return `${(safe / GIB).toFixed(1)}G`
  }
  if (safe >= MIB) {
    return `${(safe / MIB).toFixed(0)}M`
  }
  if (safe >= KIB) {
    return `${(safe / KIB).toFixed(0)}K`
  }
  return `${Math.round(safe)}B`
}

export function formatRate(bytesPerSec: number): string {
  const safe = Math.max(0, Number.isFinite(bytesPerSec) ? bytesPerSec : 0)
  if (safe >= GIB) {
    return `${(safe / GIB).toFixed(2)} GB/s`
  }
  if (safe >= MIB) {
    return `${(safe / MIB).toFixed(1)} MB/s`
  }
  if (safe >= KIB) {
    return `${(safe / KIB).toFixed(1)} KB/s`
  }
  return `${Math.round(safe)} B/s`
}

export function formatPercent(ratio: number, decimals = 1): string {
  const pct = clamp(ratio, 0, 1) * 100
  return `${pct.toFixed(decimals)}%`
}

export function formatUptime(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const mins = Math.floor((total % 3600) / 60)
  if (days > 0) {
    return `${days}d ${hours}h ${mins}m`
  }
  if (hours > 0) {
    return `${hours}h ${mins}m`
  }
  return `${mins}m`
}

export function formatInterval(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`
}

export function padLeft(value: string, width: number): string {
  if (value.length >= width) {
    return value
  }
  return `${" ".repeat(width - value.length)}${value}`
}

export function extractAppName(command: string): { readonly name: string; readonly appGroup: string } {
  const trimmed = command.trim()
  if (trimmed.length === 0) {
    return { name: "unknown", appGroup: "unknown" }
  }
  const appIdx = trimmed.indexOf(".app/")
  if (appIdx > 0) {
    const before = trimmed.slice(0, appIdx)
    const slashIdx = before.lastIndexOf("/")
    const appName = slashIdx >= 0 ? before.slice(slashIdx + 1) : before
    const lastSlash = trimmed.lastIndexOf("/")
    const binName = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed
    const shortBin = binName.split(" ")[0] ?? binName
    return { name: shortBin || appName, appGroup: appName || shortBin }
  }
  const firstToken = trimmed.split(" ")[0] ?? trimmed
  const lastSlash = firstToken.lastIndexOf("/")
  const base = lastSlash >= 0 ? firstToken.slice(lastSlash + 1) : firstToken
  const clean = base.length > 0 ? base : firstToken
  return { name: clean, appGroup: clean }
}

export function parseElapsedSeconds(etime: string): number {
  const cleaned = etime.trim()
  if (cleaned.length === 0) {
    return 0
  }
  let days = 0
  let rest = cleaned
  const dashIdx = cleaned.indexOf("-")
  if (dashIdx >= 0) {
    days = Number.parseInt(cleaned.slice(0, dashIdx), 10) || 0
    rest = cleaned.slice(dashIdx + 1)
  }
  const parts = rest.split(":").map((part) => Number.parseInt(part, 10) || 0)
  if (parts.length === 3) {
    return days * 86400 + (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0)
  }
  if (parts.length === 2) {
    return days * 86400 + (parts[0] ?? 0) * 60 + (parts[1] ?? 0)
  }
  return days * 86400 + (parts[0] ?? 0)
}
