import { clamp, extractAppName, parseElapsedSeconds } from "./format.ts"
import type {
  DiskSnapshot,
  MemorySnapshot,
  NetInterfaceSample,
  ProcessInfo,
} from "./types.ts"

function parseSwapSizeBytes(token: string): number {
  const cleaned = token.trim().replace(/,$/, "")
  const match = /^([0-9]+(?:\.[0-9]+)?)([KMGT]?)$/i.exec(cleaned)
  if (!match) {
    return 0
  }
  const value = Number.parseFloat(match[1] ?? "0")
  if (!Number.isFinite(value)) {
    return 0
  }
  const unit = (match[2] ?? "").toUpperCase()
  if (unit === "T") {
    return value * 1024 * 1024 * 1024 * 1024
  }
  if (unit === "G") {
    return value * 1024 * 1024 * 1024
  }
  if (unit === "M") {
    return value * 1024 * 1024
  }
  if (unit === "K") {
    return value * 1024
  }
  return value
}

export function parseSwapUsage(output: string): { readonly totalBytes: number; readonly usedBytes: number } {
  const totalMatch = /total\s*=\s*([0-9.]+[KMGT]?)/i.exec(output)
  const usedMatch = /used\s*=\s*([0-9.]+[KMGT]?)/i.exec(output)
  return {
    totalBytes: totalMatch ? parseSwapSizeBytes(totalMatch[1] ?? "0") : 0,
    usedBytes: usedMatch ? parseSwapSizeBytes(usedMatch[1] ?? "0") : 0,
  }
}

export function parseVmStat(
  output: string,
  totalBytes: number,
  swapOutput = "",
): MemorySnapshot {
  const pageMatch = /page size of (\d+) bytes/i.exec(output)
  const pageSize = pageMatch ? Number.parseInt(pageMatch[1] ?? "4096", 10) || 4096 : 4096

  const counts = new Map<string, number>()
  const lines = output.split("\n")
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ""
    const colon = line.indexOf(":")
    if (colon <= 0) {
      continue
    }
    const key = line.slice(0, colon).trim().replace(/^"|"$/g, "")
    const rawVal = line.slice(colon + 1).trim().replace(/\.$/, "")
    const num = Number.parseInt(rawVal, 10)
    if (Number.isFinite(num)) {
      counts.set(key, num)
    }
  }

  const active = counts.get("Pages active") ?? 0
  const wired = counts.get("Pages wired down") ?? 0
  const purgeable = counts.get("Pages purgeable") ?? 0
  const fileBacked = counts.get("File-backed pages") ?? 0
  const anonymous = counts.get("Anonymous pages") ?? 0
  const compressor = counts.get("Pages occupied by compressor") ?? 0

  const appPages = anonymous > 0 ? Math.max(0, anonymous - purgeable) : active
  const appBytes = appPages * pageSize
  const wiredBytes = wired * pageSize
  const compressedBytes = compressor * pageSize
  const cachedBytes = Math.max(0, (fileBacked + purgeable) * pageSize)
  const usedBytes = Math.min(totalBytes, appBytes + wiredBytes + compressedBytes)
  const freeBytes = Math.max(0, totalBytes - usedBytes)
  const swap = parseSwapUsage(swapOutput)

  return {
    totalBytes,
    usedBytes,
    freeBytes,
    appBytes,
    wiredBytes,
    compressedBytes,
    cachedBytes,
    swapTotalBytes: swap.totalBytes,
    swapUsedBytes: swap.usedBytes,
  }
}

export function parseProcMeminfo(output: string): MemorySnapshot {
  const values = new Map<string, number>()
  const lines = output.split("\n")
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ""
    const match = /^([A-Za-z0-9_()]+):\s+(\d+)/.exec(line)
    if (match) {
      const key = match[1] ?? ""
      const kib = Number.parseInt(match[2] ?? "0", 10)
      if (Number.isFinite(kib)) {
        values.set(key, kib * 1024)
      }
    }
  }

  const totalBytes = values.get("MemTotal") ?? 0
  const freeRaw = values.get("MemFree") ?? 0
  const buffers = values.get("Buffers") ?? 0
  const cached = (values.get("Cached") ?? 0) + (values.get("SReclaimable") ?? 0)
  const available = values.get("MemAvailable") ?? freeRaw + buffers + cached
  const usedBytes = Math.max(0, totalBytes - available)
  const swapTotalBytes = values.get("SwapTotal") ?? 0
  const swapFreeBytes = values.get("SwapFree") ?? 0
  const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes)

  return {
    totalBytes,
    usedBytes,
    freeBytes: Math.max(0, totalBytes - usedBytes),
    appBytes: usedBytes,
    wiredBytes: buffers,
    compressedBytes: 0,
    cachedBytes: cached,
    swapTotalBytes,
    swapUsedBytes,
  }
}

export function parsePsOutput(output: string): readonly ProcessInfo[] {
  const result: ProcessInfo[] = []
  const lines = output.split("\n")
  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? "").trim()
    if (raw.length === 0) {
      continue
    }
    const match = /^(\d+)\s+(\d+)\s+([0-9.]+)\s+([0-9.]+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(raw)
    if (!match) {
      continue
    }
    const pid = Number.parseInt(match[1] ?? "0", 10)
    const ppid = Number.parseInt(match[2] ?? "0", 10)
    const cpu = Number.parseFloat(match[3] ?? "0")
    const mem = Number.parseFloat(match[4] ?? "0")
    const rssKib = Number.parseInt(match[5] ?? "0", 10)
    const elapsed = match[6] ?? "00:00"
    const state = match[7] ?? "?"
    const user = match[8] ?? ""
    const command = (match[9] ?? "").trim()
    if (!Number.isFinite(pid) || pid <= 0) {
      continue
    }
    const { name, appGroup } = extractAppName(command)
    result.push({
      pid,
      ppid: Number.isFinite(ppid) ? ppid : 0,
      cpu: Number.isFinite(cpu) ? cpu : 0,
      mem: Number.isFinite(mem) ? mem : 0,
      rssBytes: (Number.isFinite(rssKib) ? rssKib : 0) * 1024,
      elapsed,
      elapsedSeconds: parseElapsedSeconds(elapsed),
      state,
      user,
      name,
      command,
      appGroup,
      processCount: 1,
    })
  }
  return result
}

function isIgnoredDarwinMount(mount: string, filesystem: string): boolean {
  if (!filesystem.startsWith("/dev/")) {
    return true
  }
  if (mount === "/System/Volumes/Data") {
    return false
  }
  if (mount.startsWith("/System/Volumes/")) {
    return true
  }
  if (mount === "/Volumes/Recovery" || mount.startsWith("/dev")) {
    return true
  }
  return false
}

function isIgnoredLinuxMount(mount: string, filesystem: string): boolean {
  if (!filesystem.startsWith("/dev/")) {
    return true
  }
  if (mount.startsWith("/snap/") || mount === "/boot/efi" || mount.startsWith("/run/")) {
    return true
  }
  return false
}

function formatDiskLabel(mount: string, platformName: string): string {
  if (platformName === "darwin" && mount === "/System/Volumes/Data") {
    return "Macintosh HD"
  }
  if (mount === "/") {
    return "Root (/)"
  }
  if (mount.startsWith("/Volumes/")) {
    return mount.slice("/Volumes/".length)
  }
  return mount
}

export function parseDfOutput(output: string, platformName: string): readonly DiskSnapshot[] {
  const rawDisks: DiskSnapshot[] = []
  const lines = output.split("\n")
  for (let i = 1; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim()
    if (line.length === 0) {
      continue
    }
    const match = /^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+)$/.exec(line)
    if (!match) {
      continue
    }
    const filesystem = match[1] ?? ""
    const totalKib = Number.parseInt(match[2] ?? "0", 10)
    const usedKib = Number.parseInt(match[3] ?? "0", 10)
    const availKib = Number.parseInt(match[4] ?? "0", 10)
    const mount = (match[6] ?? "").trim()
    if (totalKib <= 0) {
      continue
    }

    if (platformName === "darwin" && isIgnoredDarwinMount(mount, filesystem)) {
      continue
    }
    if (platformName === "linux" && isIgnoredLinuxMount(mount, filesystem)) {
      continue
    }

    const totalBytes = totalKib * 1024
    const availableBytes = availKib * 1024
    const usedBytes =
      platformName === "darwin" && mount === "/System/Volumes/Data"
        ? Math.max(0, totalBytes - availableBytes)
        : usedKib * 1024
    const ratio = totalBytes > 0 ? clamp(usedBytes / totalBytes, 0, 1) : 0
    const label = formatDiskLabel(mount, platformName)

    rawDisks.push({
      mount,
      label,
      filesystem,
      totalBytes,
      usedBytes,
      availableBytes,
      ratio,
    })
  }

  const hasDataVolume =
    platformName === "darwin" && rawDisks.some((disk) => disk.mount === "/System/Volumes/Data")
  const filtered = hasDataVolume ? rawDisks.filter((disk) => disk.mount !== "/") : rawDisks

  const seen = new Set<string>()
  return filtered.filter((disk) => {
    if (seen.has(disk.mount)) {
      return false
    }
    seen.add(disk.mount)
    return true
  })
}

function isVirtualInterface(name: string): boolean {
  const clean = name.replace(/\*$/, "")
  return (
    clean.startsWith("lo") ||
    clean.startsWith("gif") ||
    clean.startsWith("stf") ||
    clean.startsWith("awdl") ||
    clean.startsWith("llw") ||
    clean.startsWith("ap") ||
    clean.startsWith("anpi") ||
    clean.startsWith("bridge") ||
    clean.startsWith("veth") ||
    clean.startsWith("docker")
  )
}

export function parseNetstatOutput(output: string): readonly NetInterfaceSample[] {
  const byName = new Map<string, NetInterfaceSample>()
  const lines = output.split("\n")
  for (let i = 1; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim()
    if (line.length === 0) {
      continue
    }
    const parts = line.split(/\s+/)
    if (parts.length < 10) {
      continue
    }
    const network = parts[2] ?? ""
    if (!network.startsWith("<Link#")) {
      continue
    }
    const rawName = parts[0] ?? ""
    const name = rawName.replace(/\*$/, "")
    const rxBytes = Number.parseInt(parts[parts.length - 5] ?? "0", 10)
    const txBytes = Number.parseInt(parts[parts.length - 2] ?? "0", 10)
    if (!Number.isFinite(rxBytes) || !Number.isFinite(txBytes)) {
      continue
    }
    const existing = byName.get(name)
    if (!existing || rxBytes + txBytes > existing.rxBytes + existing.txBytes) {
      byName.set(name, { name, rxBytes, txBytes })
    }
  }
  return Array.from(byName.values())
}

export function parseProcNetDev(output: string): readonly NetInterfaceSample[] {
  const result: NetInterfaceSample[] = []
  const lines = output.split("\n")
  for (let i = 2; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim()
    const colon = line.indexOf(":")
    if (colon <= 0) {
      continue
    }
    const name = line.slice(0, colon).trim()
    const fields = line.slice(colon + 1).trim().split(/\s+/)
    if (fields.length < 10) {
      continue
    }
    const rxBytes = Number.parseInt(fields[0] ?? "0", 10)
    const txBytes = Number.parseInt(fields[8] ?? "0", 10)
    if (Number.isFinite(rxBytes) && Number.isFinite(txBytes)) {
      result.push({ name, rxBytes, txBytes })
    }
  }
  return result
}

export function pickPrimaryInterface(
  samples: readonly NetInterfaceSample[],
): NetInterfaceSample | null {
  if (samples.length === 0) {
    return null
  }
  const physical = samples.filter((s) => !isVirtualInterface(s.name))
  const pool = physical.length > 0 ? physical : samples
  return pool.reduce<NetInterfaceSample | null>((best, current) => {
    if (!best) {
      return current
    }
    const bestScore = best.rxBytes + best.txBytes
    const curScore = current.rxBytes + current.txBytes
    return curScore > bestScore ? current : best
  }, null)
}
