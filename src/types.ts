export type SortKey = "cpu" | "mem" | "pid" | "name" | "time"
export type SortDir = "desc" | "asc"
export type ChartMode = "cpu" | "net" | "mem" | "ridge" | "audio" | "iso"
export type RightPanelMode = "die" | "radar"
export type WallStyle = "aurora" | "ridge" | "audio"

export interface CpuCoreSample {
  readonly id: number
  readonly usage: number
}

export interface CpuSnapshot {
  readonly model: string
  readonly coreCount: number
  readonly total: number
  readonly user: number
  readonly sys: number
  readonly idle: number
  readonly cores: readonly CpuCoreSample[]
  readonly load1: number
  readonly load5: number
  readonly load15: number
}

export interface MemorySnapshot {
  readonly totalBytes: number
  readonly usedBytes: number
  readonly freeBytes: number
  readonly appBytes: number
  readonly wiredBytes: number
  readonly compressedBytes: number
  readonly cachedBytes: number
  readonly swapTotalBytes: number
  readonly swapUsedBytes: number
}

export interface DiskSnapshot {
  readonly mount: string
  readonly label: string
  readonly filesystem: string
  readonly totalBytes: number
  readonly usedBytes: number
  readonly availableBytes: number
  readonly ratio: number
}

export interface NetInterfaceSample {
  readonly name: string
  readonly rxBytes: number
  readonly txBytes: number
}

export interface NetworkSnapshot {
  readonly interfaceName: string
  readonly rxBytesPerSec: number
  readonly txBytesPerSec: number
  readonly rxTotalBytes: number
  readonly txTotalBytes: number
}

export interface ProcessInfo {
  readonly pid: number
  readonly ppid: number
  readonly cpu: number
  readonly mem: number
  readonly rssBytes: number
  readonly elapsed: string
  readonly elapsedSeconds: number
  readonly state: string
  readonly user: string
  readonly name: string
  readonly command: string
  readonly appGroup: string
  readonly processCount: number
}

export interface SystemSnapshot {
  readonly timestamp: number
  readonly hostname: string
  readonly platform: string
  readonly arch: string
  readonly uptimeSeconds: number
  readonly cpu: CpuSnapshot
  readonly memory: MemorySnapshot
  readonly disks: readonly DiskSnapshot[]
  readonly network: NetworkSnapshot
  readonly processes: readonly ProcessInfo[]
  readonly totalProcessCount: number
  readonly error: string | null
}

export interface HistoryBuffers {
  readonly cpu: readonly number[]
  readonly cpuUser: readonly number[]
  readonly cpuSys: readonly number[]
  readonly mem: readonly number[]
  readonly memApp: readonly number[]
  readonly netRx: readonly number[]
  readonly netTx: readonly number[]
  readonly coreSlices: readonly (readonly number[])[]
  readonly timestamps: readonly number[]
}

export type ActiveModal = "none" | "detail" | "kill" | "help"

export type SignalChoice = "SIGTERM" | "SIGKILL" | "SIGINT"

export interface AppState {
  readonly snapshot: SystemSnapshot
  readonly history: HistoryBuffers
  readonly sortKey: SortKey
  readonly sortDir: SortDir
  readonly chartMode: ChartMode
  readonly rightPanelMode: RightPanelMode
  readonly showProcesses: boolean
  readonly audioSim: boolean
  readonly wallMode: boolean
  readonly wallStyle: WallStyle
  readonly filter: string
  readonly filterActive: boolean
  readonly groupByApp: boolean
  readonly selectedId: string
  readonly paused: boolean
  readonly intervalMs: number
  readonly themeIndex: number
  readonly modal: ActiveModal
  readonly pendingSignal: SignalChoice
  readonly statusMessage: string
  readonly statusKind: "info" | "success" | "error"
  readonly demoMode: boolean
  readonly sampleCount: number
}
