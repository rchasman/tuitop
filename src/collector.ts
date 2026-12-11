import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { arch, cpus, hostname, loadavg, platform, totalmem, uptime } from "node:os"
import { clamp } from "./format.ts"
import {
  parseDfOutput,
  parseNetstatOutput,
  parseProcMeminfo,
  parseProcNetDev,
  parsePsOutput,
  parseVmStat,
  pickPrimaryInterface,
} from "./parsers.ts"
import type {
  CpuCoreSample,
  CpuSnapshot,
  DiskSnapshot,
  MemorySnapshot,
  NetInterfaceSample,
  NetworkSnapshot,
  ProcessInfo,
  SystemSnapshot,
} from "./types.ts"

export interface SystemSource {
  readonly sample: () => Promise<SystemSnapshot>
}

interface RawCoreTimes {
  readonly user: number
  readonly sys: number
  readonly idle: number
  readonly total: number
}

function readCpuTimes(): { readonly model: string; readonly cores: readonly RawCoreTimes[] } {
  const list = cpus()
  const model = list[0]?.model.trim() || "CPU"
  const cores = list.map((cpu) => {
    const user = cpu.times.user + cpu.times.nice
    const sys = cpu.times.sys + cpu.times.irq
    const idle = cpu.times.idle
    return {
      user,
      sys,
      idle,
      total: user + sys + idle,
    }
  })
  return { model, cores }
}

function runCommand(file: string, args: readonly string[], timeoutMs = 2500): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          reject(err)
          return
        }
        resolve(stdout)
      },
    )
  })
}

async function runCommandOrEmpty(file: string, args: readonly string[]): Promise<string> {
  try {
    return await runCommand(file, args)
  } catch {
    return ""
  }
}

export function createLiveSource(): SystemSource {
  const osPlatform = platform()
  const osArch = arch()
  const host = hostname()
  const totalMemory = totalmem()

  let prevCpu = readCpuTimes().cores
  let prevNet: NetInterfaceSample | null = null
  let prevNetTime = Date.now()
  let cachedDisks: readonly DiskSnapshot[] = []
  let diskTick = 0

  return {
    async sample(): Promise<SystemSnapshot> {
      const now = Date.now()
      const currentCpu = readCpuTimes()

      let sumUser = 0
      let sumSys = 0
      let sumIdle = 0
      let sumTotal = 0

      const coreSamples: CpuCoreSample[] = currentCpu.cores.map((cur, idx) => {
        const before = prevCpu[idx] ?? cur
        const dUser = Math.max(0, cur.user - before.user)
        const dSys = Math.max(0, cur.sys - before.sys)
        const dIdle = Math.max(0, cur.idle - before.idle)
        const dTotal = Math.max(0, cur.total - before.total)
        sumUser += dUser
        sumSys += dSys
        sumIdle += dIdle
        sumTotal += dTotal
        const usage = dTotal > 0 ? clamp(1 - dIdle / dTotal, 0, 1) : 0
        return { id: idx, usage }
      })
      prevCpu = currentCpu.cores

      const loads = loadavg()
      const cpu: CpuSnapshot = {
        model: currentCpu.model,
        coreCount: currentCpu.cores.length,
        total: sumTotal > 0 ? clamp(1 - sumIdle / sumTotal, 0, 1) : 0,
        user: sumTotal > 0 ? clamp(sumUser / sumTotal, 0, 1) : 0,
        sys: sumTotal > 0 ? clamp(sumSys / sumTotal, 0, 1) : 0,
        idle: sumTotal > 0 ? clamp(sumIdle / sumTotal, 0, 1) : 1,
        cores: coreSamples,
        load1: loads[0] ?? 0,
        load5: loads[1] ?? 0,
        load15: loads[2] ?? 0,
      }

      const shouldRefreshDisks = cachedDisks.length === 0 || diskTick % 10 === 0
      diskTick += 1

      const psPromise = runCommandOrEmpty("/bin/ps", [
        "-axo",
        "pid=,ppid=,pcpu=,pmem=,rss=,etime=,state=,user=,comm=",
      ])
      const dfPromise = shouldRefreshDisks
        ? runCommandOrEmpty("/bin/df", ["-kP"])
        : Promise.resolve("")

      const memPromise =
        osPlatform === "darwin"
          ? Promise.all([
              runCommandOrEmpty("/usr/bin/vm_stat", []),
              runCommandOrEmpty("/usr/sbin/sysctl", ["vm.swapusage"]),
            ]).then(([vmOut, swapOut]) => parseVmStat(vmOut, totalMemory, swapOut))
          : readFile("/proc/meminfo", "utf8")
              .then((text) => parseProcMeminfo(text))
              .catch((): MemorySnapshot => ({
                totalBytes: totalMemory,
                usedBytes: 0,
                freeBytes: totalMemory,
                appBytes: 0,
                wiredBytes: 0,
                compressedBytes: 0,
                cachedBytes: 0,
                swapTotalBytes: 0,
                swapUsedBytes: 0,
              }))

      const netPromise =
        osPlatform === "darwin"
          ? runCommandOrEmpty("/usr/sbin/netstat", ["-ibn"]).then((out) =>
              parseNetstatOutput(out),
            )
          : readFile("/proc/net/dev", "utf8")
              .then((text) => parseProcNetDev(text))
              .catch((): readonly NetInterfaceSample[] => [])

      const [psOut, dfOut, memory, netSamples] = await Promise.all([
        psPromise,
        dfPromise,
        memPromise,
        netPromise,
      ])

      if (dfOut.length > 0) {
        cachedDisks = parseDfOutput(dfOut, osPlatform)
      }

      const processes = parsePsOutput(psOut)
      const primaryNet = pickPrimaryInterface(netSamples)
      const elapsedSec = Math.max(0.1, (now - prevNetTime) / 1000)
      let rxBytesPerSec = 0
      let txBytesPerSec = 0
      if (primaryNet && prevNet && prevNet.name === primaryNet.name) {
        rxBytesPerSec = Math.max(0, (primaryNet.rxBytes - prevNet.rxBytes) / elapsedSec)
        txBytesPerSec = Math.max(0, (primaryNet.txBytes - prevNet.txBytes) / elapsedSec)
      }
      prevNet = primaryNet
      prevNetTime = now

      const network: NetworkSnapshot = {
        interfaceName: primaryNet ? primaryNet.name : "none",
        rxBytesPerSec,
        txBytesPerSec,
        rxTotalBytes: primaryNet ? primaryNet.rxBytes : 0,
        txTotalBytes: primaryNet ? primaryNet.txBytes : 0,
      }

      return {
        timestamp: now,
        hostname: host,
        platform: osPlatform,
        arch: osArch,
        uptimeSeconds: uptime(),
        cpu,
        memory,
        disks: cachedDisks,
        network,
        processes,
        totalProcessCount: processes.length,
        error: null,
      }
    },
  }
}

interface DemoProcSeed {
  readonly pid: number
  readonly ppid: number
  readonly baseCpu: number
  readonly baseMem: number
  readonly rssGiB: number
  readonly elapsed: string
  readonly elapsedSeconds: number
  readonly user: string
  readonly name: string
  readonly appGroup: string
  readonly command: string
  readonly phase: number
}

const DEMO_SEEDS: readonly DemoProcSeed[] = [
  {
    pid: 4120,
    ppid: 1,
    baseCpu: 34.2,
    baseMem: 11.4,
    rssGiB: 3.65,
    elapsed: "04:18:12",
    elapsedSeconds: 15492,
    user: "roey",
    name: "Google Chrome Helper (Renderer)",
    appGroup: "Google Chrome",
    command: "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper",
    phase: 0.2,
  },
  {
    pid: 4124,
    ppid: 4120,
    baseCpu: 12.8,
    baseMem: 6.2,
    rssGiB: 1.98,
    elapsed: "04:18:05",
    elapsedSeconds: 15485,
    user: "roey",
    name: "Google Chrome Helper (GPU)",
    appGroup: "Google Chrome",
    command: "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper (GPU).app/Contents/MacOS/Google Chrome Helper (GPU)",
    phase: 1.1,
  },
  {
    pid: 7810,
    ppid: 1,
    baseCpu: 28.5,
    baseMem: 8.9,
    rssGiB: 2.85,
    elapsed: "01:42:33",
    elapsedSeconds: 6153,
    user: "roey",
    name: "scriptc",
    appGroup: "scriptc",
    command: "/usr/local/bin/scriptc build src/app.ts --strip -o bin/tuitop",
    phase: 0.7,
  },
  {
    pid: 2291,
    ppid: 1,
    baseCpu: 16.4,
    baseMem: 7.5,
    rssGiB: 2.4,
    elapsed: "09:11:02",
    elapsedSeconds: 33062,
    user: "roey",
    name: "Cursor Helper",
    appGroup: "Cursor",
    command: "/Applications/Cursor.app/Contents/MacOS/Cursor",
    phase: 1.9,
  },
  {
    pid: 1842,
    ppid: 1,
    baseCpu: 9.6,
    baseMem: 5.8,
    rssGiB: 1.86,
    elapsed: "1-04:12:40",
    elapsedSeconds: 101560,
    user: "roey",
    name: "Docker Desktop",
    appGroup: "Docker Desktop",
    command: "/Applications/Docker.app/Contents/MacOS/Docker",
    phase: 2.5,
  },
  {
    pid: 5109,
    ppid: 1,
    baseCpu: 8.1,
    baseMem: 3.1,
    rssGiB: 0.99,
    elapsed: "00:38:15",
    elapsedSeconds: 2295,
    user: "roey",
    name: "ghostty",
    appGroup: "Ghostty",
    command: "/Applications/Ghostty.app/Contents/MacOS/ghostty",
    phase: 3.0,
  },
  {
    pid: 6042,
    ppid: 1,
    baseCpu: 6.3,
    baseMem: 2.6,
    rssGiB: 0.83,
    elapsed: "02:05:19",
    elapsedSeconds: 7519,
    user: "roey",
    name: "bun",
    appGroup: "bun",
    command: "/Users/roey/.bun/bin/bun run dev",
    phase: 0.4,
  },
  {
    pid: 3190,
    ppid: 1,
    baseCpu: 4.5,
    baseMem: 2.2,
    rssGiB: 0.7,
    elapsed: "06:44:01",
    elapsedSeconds: 24241,
    user: "roey",
    name: "ollama",
    appGroup: "Ollama",
    command: "/usr/local/bin/ollama serve",
    phase: 2.1,
  },
  {
    pid: 892,
    ppid: 1,
    baseCpu: 3.2,
    baseMem: 1.4,
    rssGiB: 0.45,
    elapsed: "2-11:03:20",
    elapsedSeconds: 212600,
    user: "_windowserver",
    name: "WindowServer",
    appGroup: "WindowServer",
    command: "/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer -daemon",
    phase: 1.5,
  },
  {
    pid: 9411,
    ppid: 5109,
    baseCpu: 2.1,
    baseMem: 0.8,
    rssGiB: 0.25,
    elapsed: "00:12:04",
    elapsedSeconds: 724,
    user: "roey",
    name: "node",
    appGroup: "node",
    command: "/opt/homebrew/bin/node src/app.ts",
    phase: 2.8,
  },
  {
    pid: 1,
    ppid: 0,
    baseCpu: 0.4,
    baseMem: 0.1,
    rssGiB: 0.05,
    elapsed: "2-11:04:01",
    elapsedSeconds: 212641,
    user: "root",
    name: "launchd",
    appGroup: "launchd",
    command: "/sbin/launchd",
    phase: 0.0,
  },
]

export function createDemoSnapshot(step: number): SystemSnapshot {
  const t = step * 0.45
  const coreCount = 12
  const cores: CpuCoreSample[] = Array.from({ length: coreCount }, (_, idx) => {
    const wave =
      0.34 +
      0.24 * Math.sin(t + idx * 0.65) +
      0.16 * Math.cos(t * 0.55 - idx * 0.4) +
      (idx < 4 ? 0.12 : -0.06)
    return { id: idx, usage: clamp(wave, 0.04, 0.96) }
  })

  const total = cores.reduce((sum, c) => sum + c.usage, 0) / coreCount
  const user = clamp(total * 0.74, 0, 1)
  const sys = clamp(total - user, 0, 1)

  const totalBytes = 32 * 1024 * 1024 * 1024
  const memWave = 0.64 + 0.08 * Math.sin(t * 0.35)
  const usedBytes = Math.round(totalBytes * memWave)
  const appBytes = Math.round(usedBytes * 0.64)
  const wiredBytes = Math.round(usedBytes * 0.21)
  const compressedBytes = Math.max(0, usedBytes - appBytes - wiredBytes)
  const cachedBytes = Math.round(totalBytes * 0.14)

  const rxRate = Math.max(0, (3.8 + 3.2 * Math.sin(t * 0.7) + 1.4 * Math.cos(t * 1.3)) * 1024 * 1024)
  const txRate = Math.max(0, (1.4 + 1.1 * Math.cos(t * 0.6) + 0.5 * Math.sin(t * 1.1)) * 1024 * 1024)

  const processes: ProcessInfo[] = DEMO_SEEDS.map((seed) => {
    const swing = 1 + 0.28 * Math.sin(t + seed.phase)
    return {
      pid: seed.pid,
      ppid: seed.ppid,
      cpu: Math.max(0, Number((seed.baseCpu * swing).toFixed(1))),
      mem: Math.max(0, Number((seed.baseMem * (0.96 + 0.06 * Math.cos(t * 0.3 + seed.phase))).toFixed(1))),
      rssBytes: Math.round(seed.rssGiB * 1024 * 1024 * 1024),
      elapsed: seed.elapsed,
      elapsedSeconds: seed.elapsedSeconds + step,
      state: "R",
      user: seed.user,
      name: seed.name,
      command: seed.command,
      appGroup: seed.appGroup,
      processCount: 1,
    }
  })

  return {
    timestamp: 1700000000000 + step * 1000,
    hostname: "studio-m5",
    platform: "darwin",
    arch: "arm64",
    uptimeSeconds: 212641 + step,
    cpu: {
      model: "Apple M5 Max",
      coreCount,
      total,
      user,
      sys,
      idle: clamp(1 - total, 0, 1),
      cores,
      load1: Number((2.4 + 0.9 * Math.sin(t * 0.4)).toFixed(2)),
      load5: 2.18,
      load15: 1.94,
    },
    memory: {
      totalBytes,
      usedBytes,
      freeBytes: totalBytes - usedBytes,
      appBytes,
      wiredBytes,
      compressedBytes,
      cachedBytes,
      swapTotalBytes: 2 * 1024 * 1024 * 1024,
      swapUsedBytes: Math.round(0.32 * 1024 * 1024 * 1024),
    },
    disks: [
      {
        mount: "/System/Volumes/Data",
        label: "Macintosh HD",
        filesystem: "/dev/disk3s5",
        totalBytes: 2 * 1024 * 1024 * 1024 * 1024,
        usedBytes: Math.round(0.94 * 1024 * 1024 * 1024 * 1024),
        availableBytes: Math.round(1.06 * 1024 * 1024 * 1024 * 1024),
        ratio: 0.47,
      },
      {
        mount: "/Volumes/WorkSSD",
        label: "WorkSSD",
        filesystem: "/dev/disk5s1",
        totalBytes: 4 * 1024 * 1024 * 1024 * 1024,
        usedBytes: Math.round(2.96 * 1024 * 1024 * 1024 * 1024),
        availableBytes: Math.round(1.04 * 1024 * 1024 * 1024 * 1024),
        ratio: 0.74,
      },
    ],
    network: {
      interfaceName: "en0",
      rxBytesPerSec: rxRate,
      txBytesPerSec: txRate,
      rxTotalBytes: 18.4 * 1024 * 1024 * 1024 + step * Math.round(rxRate),
      txTotalBytes: 6.2 * 1024 * 1024 * 1024 + step * Math.round(txRate),
    },
    processes,
    totalProcessCount: processes.length,
    error: null,
  }
}

export function createDemoSource(): SystemSource {
  let step = 0
  return {
    async sample(): Promise<SystemSnapshot> {
      const snap = createDemoSnapshot(step)
      step += 1
      return snap
    },
  }
}
