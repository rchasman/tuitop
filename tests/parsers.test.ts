import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  parseDfOutput,
  parseNetstatOutput,
  parseProcMeminfo,
  parseProcNetDev,
  parsePsOutput,
  parseSwapUsage,
  parseVmStat,
  pickPrimaryInterface,
} from "../src/parsers.ts"

const MAC_VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                  2000000.
Pages active:                                2800000.
Pages inactive:                              2500000.
Pages wired down:                             350000.
Pages purgeable:                              200000.
File-backed pages:                           1500000.
Anonymous pages:                             4200000.
Pages occupied by compressor:                  25000.
`

const MAC_SWAP = "vm.swapusage: total = 2048.00M  used = 512.00M  free = 1536.00M  (encrypted)"

describe("memory parsers", () => {
  it("parses macOS vm_stat and swapusage accurately", () => {
    const total = 128 * 1024 * 1024 * 1024
    const mem = parseVmStat(MAC_VM_STAT, total, MAC_SWAP)
    assert.equal(mem.totalBytes, total)
    assert.equal(mem.appBytes, (4200000 - 200000) * 16384)
    assert.equal(mem.wiredBytes, 350000 * 16384)
    assert.equal(mem.compressedBytes, 25000 * 16384)
    assert.equal(mem.usedBytes, mem.appBytes + mem.wiredBytes + mem.compressedBytes)
    assert.equal(mem.cachedBytes, (1500000 + 200000) * 16384)
    assert.equal(mem.swapTotalBytes, 2048 * 1024 * 1024)
    assert.equal(mem.swapUsedBytes, 512 * 1024 * 1024)
  })

  it("parses swap usage units (G/M/K)", () => {
    const swap = parseSwapUsage("vm.swapusage: total = 4.00G  used = 1.50G  free = 2.50G")
    assert.equal(swap.totalBytes, 4 * 1024 * 1024 * 1024)
    assert.equal(swap.usedBytes, 1.5 * 1024 * 1024 * 1024)
  })

  it("parses Linux /proc/meminfo", () => {
    const sample = [
      "MemTotal:       16384000 kB",
      "MemFree:         2000000 kB",
      "MemAvailable:    8192000 kB",
      "Buffers:          500000 kB",
      "Cached:          4000000 kB",
      "SReclaimable:     500000 kB",
      "SwapTotal:       2097152 kB",
      "SwapFree:        1048576 kB",
    ].join("\n")
    const mem = parseProcMeminfo(sample)
    assert.equal(mem.totalBytes, 16384000 * 1024)
    assert.equal(mem.usedBytes, (16384000 - 8192000) * 1024)
    assert.equal(mem.cachedBytes, 4500000 * 1024)
    assert.equal(mem.swapUsedBytes, 1048576 * 1024)
  })
})

describe("ps parser", () => {
  it("parses processes including paths with spaces and .app bundles", () => {
    const sample = [
      "    1     0   0.4  0.1  50048 01-10:30:07 Ss   root   /sbin/launchd",
      " 4120     1  34.2  8.5 1048576 04:18:12 R    roey   /Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      " 9001  4120   1.2  0.4   8192   05:10 S    roey   /usr/local/bin/node",
    ].join("\n")
    const procs = parsePsOutput(sample)
    assert.equal(procs.length, 3)
    assert.equal(procs[0]?.pid, 1)
    assert.equal(procs[0]?.name, "launchd")
    assert.equal(procs[0]?.elapsedSeconds, 86400 + 10 * 3600 + 30 * 60 + 7)
    assert.equal(procs[1]?.appGroup, "Google Chrome")
    assert.equal(procs[1]?.rssBytes, 1048576 * 1024)
    assert.equal(procs[2]?.elapsedSeconds, 5 * 60 + 10)
  })
})

describe("df parser", () => {
  it("deduplicates macOS APFS root vs Data volume and ignores internal mounts", () => {
    const sample = [
      "Filesystem     1024-blocks      Used  Available Capacity  Mounted on",
      "/dev/disk3s1s1  2000000000  13000000 1500000000     1%    /",
      "devfs                  200       200          0   100%    /dev",
      "/dev/disk3s6    2000000000   1000000 1500000000     1%    /System/Volumes/VM",
      "/dev/disk3s5    2000000000 350000000 1500000000    19%    /System/Volumes/Data",
      "/dev/disk3s3    2000000000   3000000 1500000000     1%    /Volumes/Recovery",
      "/dev/disk5s1    4000000000 2000000000 2000000000   50%    /Volumes/Media Drive",
    ].join("\n")
    const disks = parseDfOutput(sample, "darwin")
    assert.equal(disks.length, 2)
    assert.equal(disks[0]?.label, "Macintosh HD")
    assert.equal(disks[0]?.usedBytes, (2000000000 - 1500000000) * 1024)
    assert.equal(disks[1]?.label, "Media Drive")
    assert.equal(disks[1]?.ratio, 0.5)
  })
})

describe("network parsers", () => {
  it("parses macOS netstat -ibn with and without MAC address columns", () => {
    const sample = [
      "Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll",
      "lo0        16384 <Link#1>                        342704     0  360807180   342704     0  360807180     0",
      "en0        1500  <Link#6>    be:6f:28:c8:65:ce    50000     0 9876543210    40000     0 1234567890     0",
      "en0        1500  192.168.1     192.168.1.42       50000     - 9876543210    40000     - 1234567890     -",
    ].join("\n")
    const samples = parseNetstatOutput(sample)
    assert.equal(samples.length, 2)
    const primary = pickPrimaryInterface(samples)
    assert.equal(primary?.name, "en0")
    assert.equal(primary?.rxBytes, 9876543210)
    assert.equal(primary?.txBytes, 1234567890)
  })

  it("parses Linux /proc/net/dev", () => {
    const sample = [
      "Inter-|   Receive                                                |  Transmit",
      " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
      "    lo: 1000 10 0 0 0 0 0 0 1000 10 0 0 0 0 0 0",
      "  eth0: 5500000 4000 0 0 0 0 0 0 2200000 3000 0 0 0 0 0 0",
    ].join("\n")
    const samples = parseProcNetDev(sample)
    const primary = pickPrimaryInterface(samples)
    assert.equal(primary?.name, "eth0")
    assert.equal(primary?.rxBytes, 5500000)
    assert.equal(primary?.txBytes, 2200000)
  })
})
