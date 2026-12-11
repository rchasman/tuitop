import Accelerate
import AudioToolbox
import CoreAudio
import Foundation

// Streams 30 fps live macOS system audio analysis frames to stdout as compact CSV lines:
//   rmsL,rmsR,peakL,peakR|w0,w1,...,w95|b0,b1,...,b31
// Uses CoreAudio Process Tap (macOS 14.2+) so no virtual audio driver (e.g. BlackHole) is needed.

final class RingAnalyzer {
  private let lock = NSLock()
  private let cap = 2048
  private var ringL: [Float]
  private var ringR: [Float]
  private var writeIdx = 0
  private var sampleRate: Float = 48_000

  init() {
    ringL = Array(repeating: 0, count: cap)
    ringR = Array(repeating: 0, count: cap)
  }

  func setSampleRate(_ sr: Double) {
    lock.lock()
    sampleRate = Float(max(8000, sr))
    lock.unlock()
  }

  func pushInterleaved(_ ptr: UnsafePointer<Float>, frames: Int, channels: Int) {
    guard frames > 0, channels > 0 else { return }
    lock.lock()
    let ch = max(1, channels)
    for i in 0..<frames {
      let l = ptr[i * ch]
      let r = ch > 1 ? ptr[i * ch + 1] : l
      ringL[writeIdx] = l
      ringR[writeIdx] = r
      writeIdx = (writeIdx + 1) % cap
    }
    lock.unlock()
  }

  func pushPlanar(left: UnsafePointer<Float>, right: UnsafePointer<Float>?, frames: Int) {
    guard frames > 0 else { return }
    lock.lock()
    for i in 0..<frames {
      let l = left[i]
      let r = right != nil ? right![i] : l
      ringL[writeIdx] = l
      ringR[writeIdx] = r
      writeIdx = (writeIdx + 1) % cap
    }
    lock.unlock()
  }

  func snapshotLine() -> String {
    let fftSize = 512
    var bufL = [Float](repeating: 0, count: fftSize)
    var bufR = [Float](repeating: 0, count: fftSize)
    var mono = [Float](repeating: 0, count: fftSize)
    var sr: Float = 48_000

    lock.lock()
    sr = sampleRate
    let start = (writeIdx - fftSize + cap) % cap
    for i in 0..<fftSize {
      let idx = (start + i) % cap
      let l = ringL[idx]
      let r = ringR[idx]
      bufL[i] = l
      bufR[i] = r
      mono[i] = (l + r) * 0.5
    }
    lock.unlock()

    // Stereo RMS and peak.
    var sumL: Float = 0
    var sumR: Float = 0
    var peakL: Float = 0
    var peakR: Float = 0
    for i in 0..<fftSize {
      let al = abs(bufL[i])
      let ar = abs(bufR[i])
      sumL += al * al
      sumR += ar * ar
      if al > peakL { peakL = al }
      if ar > peakR { peakR = ar }
    }
    let rmsL = min(1, sqrt(sumL / Float(fftSize)) * 2.2)
    let rmsR = min(1, sqrt(sumR / Float(fftSize)) * 2.2)
    peakL = min(1, peakL)
    peakR = min(1, peakR)

    // Rising zero-crossing trigger in the first half so periodic waveforms lock steadily.
    let waveLen = 96
    var trig = 0
    let searchMax = fftSize - waveLen * 2 - 2
    if searchMax > 1 {
      for i in 1..<searchMax {
        if mono[i - 1] <= 0 && mono[i] > 0.004 {
          trig = i
          break
        }
      }
    }

    var waveParts: [String] = []
    waveParts.reserveCapacity(waveLen)
    for i in 0..<waveLen {
      let sampleIdx = min(fftSize - 1, trig + i * 2)
      let clamped = max(-1, min(1, mono[sampleIdx]))
      waveParts.append(String(format: "%.3f", clamped))
    }

    // Real-to-complex FFT via Accelerate vDSP for 32 log-spaced spectrum bands (40 Hz .. 16 kHz).
    let log2n = vDSP_Length(9) // 2^9 = 512
    var windowed = [Float](repeating: 0, count: fftSize)
    var window = [Float](repeating: 0, count: fftSize)
    vDSP_hann_window(&window, vDSP_Length(fftSize), Int32(vDSP_HANN_NORM))
    vDSP_vmul(mono, 1, window, 1, &windowed, 1, vDSP_Length(fftSize))

    let halfN = fftSize / 2
    var realp = [Float](repeating: 0, count: halfN)
    var imagp = [Float](repeating: 0, count: halfN)
    var mags = [Float](repeating: 0, count: halfN)

    if let setup = vDSP_create_fftsetup(log2n, FFTRadix(kFFTRadix2)) {
      realp.withUnsafeMutableBufferPointer { rBuf in
        imagp.withUnsafeMutableBufferPointer { iBuf in
          var split = DSPSplitComplex(realp: rBuf.baseAddress!, imagp: iBuf.baseAddress!)
          windowed.withUnsafeBufferPointer { wBuf in
            wBuf.baseAddress!.withMemoryRebound(to: DSPComplex.self, capacity: halfN) { cPtr in
              vDSP_ctoz(cPtr, 2, &split, 1, vDSP_Length(halfN))
            }
          }
          vDSP_fft_zrip(setup, &split, 1, log2n, FFTDirection(FFT_FORWARD))
          vDSP_zvmags(&split, 1, &mags, 1, vDSP_Length(halfN))
        }
      }
      vDSP_destroy_fftsetup(setup)
    }

    let bandCount = 32
    let minFreq: Float = 40
    let maxFreq: Float = min(16_000, sr * 0.45)
    let binHz = sr / Float(fftSize)
    var bandParts: [String] = []
    bandParts.reserveCapacity(bandCount)

    for b in 0..<bandCount {
      let f0 = minFreq * pow(maxFreq / minFreq, Float(b) / Float(bandCount))
      let f1 = minFreq * pow(maxFreq / minFreq, Float(b + 1) / Float(bandCount))
      let i0 = max(1, min(halfN - 1, Int(floor(f0 / binHz))))
      let i1 = max(i0, min(halfN - 1, Int(ceil(f1 / binHz))))
      var energy: Float = 0
      for k in i0...i1 {
        energy += mags[k]
      }
      energy /= Float(max(1, i1 - i0 + 1))
      // Convert squared FFT magnitude to perceptual 0..1 dB scale.
      let amp = sqrt(energy) / Float(fftSize)
      let db = 20 * log10(max(amp, 1e-6))
      let norm = max(0, min(1, (db + 64) / 54))
      bandParts.append(String(format: "%.3f", norm))
    }

    let head = String(format: "%.3f,%.3f,%.3f,%.3f", rmsL, rmsR, peakL, peakR)
    return "\(head)|\(waveParts.joined(separator: ","))|\(bandParts.joined(separator: ","))"
  }
}

var tapID: AudioObjectID = kAudioObjectUnknown
var aggID: AudioObjectID = kAudioObjectUnknown
var ioProcID: AudioDeviceIOProcID?
var running = true

func cleanup() {
  if aggID != kAudioObjectUnknown {
    if let proc = ioProcID {
      AudioDeviceStop(aggID, proc)
      AudioDeviceDestroyIOProcID(aggID, proc)
      ioProcID = nil
    }
    AudioHardwareDestroyAggregateDevice(aggID)
    aggID = kAudioObjectUnknown
  }
  if tapID != kAudioObjectUnknown {
    AudioHardwareDestroyProcessTap(tapID)
    tapID = kAudioObjectUnknown
  }
}

signal(SIGINT) { _ in running = false }
signal(SIGTERM) { _ in running = false }
signal(SIGPIPE, SIG_IGN)

let tapUUID = UUID()
let tapDesc = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
tapDesc.uuid = tapUUID
tapDesc.muteBehavior = .unmuted
tapDesc.name = "tuitop-system-tap"

let tapStatus = AudioHardwareCreateProcessTap(tapDesc, &tapID)
guard tapStatus == noErr, tapID != kAudioObjectUnknown else {
  fputs("error: AudioHardwareCreateProcessTap failed (\(tapStatus))\n", stderr)
  exit(2)
}

let aggUID = "dev.tuitop.tap.\(UUID().uuidString)"
let aggDict: [String: Any] = [
  kAudioAggregateDeviceNameKey as String: "tuitop-tap-aggregate",
  kAudioAggregateDeviceUIDKey as String: aggUID,
  kAudioAggregateDeviceIsPrivateKey as String: true,
  kAudioAggregateDeviceIsStackedKey as String: false,
  kAudioAggregateDeviceTapAutoStartKey as String: true,
  kAudioAggregateDeviceTapListKey as String: [
    [
      kAudioSubTapDriftCompensationKey as String: true,
      kAudioSubTapUIDKey as String: tapUUID.uuidString,
    ]
  ],
]

let aggStatus = AudioHardwareCreateAggregateDevice(aggDict as CFDictionary, &aggID)
guard aggStatus == noErr, aggID != kAudioObjectUnknown else {
  fputs("error: AudioHardwareCreateAggregateDevice failed (\(aggStatus))\n", stderr)
  cleanup()
  exit(3)
}

let analyzer = RingAnalyzer()

// Read actual sample rate of the aggregate tap device.
var srAddr = AudioObjectPropertyAddress(
  mSelector: kAudioDevicePropertyNominalSampleRate,
  mScope: kAudioObjectPropertyScopeGlobal,
  mElement: kAudioObjectPropertyElementMain
)
var actualSR: Double = 48_000
var srSize = UInt32(MemoryLayout<Double>.size)
if AudioObjectGetPropertyData(aggID, &srAddr, 0, nil, &srSize, &actualSR) == noErr {
  analyzer.setSampleRate(actualSR)
}

let procStatus = AudioDeviceCreateIOProcIDWithBlock(&ioProcID, aggID, nil) {
  _, inInputData, _, _, _ in
  let abl = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: inInputData))
  guard abl.count > 0 else { return }
  if abl.count == 1 {
    let b = abl[0]
    guard let data = b.mData else { return }
    let channels = Int(max(1, b.mNumberChannels))
    let frames = Int(b.mDataByteSize) / (MemoryLayout<Float>.size * channels)
    let ptr = data.assumingMemoryBound(to: Float.self)
    analyzer.pushInterleaved(ptr, frames: frames, channels: channels)
  } else {
    let b0 = abl[0]
    guard let d0 = b0.mData else { return }
    let frames = Int(b0.mDataByteSize) / MemoryLayout<Float>.size
    let left = d0.assumingMemoryBound(to: Float.self)
    let right = abl[1].mData?.assumingMemoryBound(to: Float.self)
    analyzer.pushPlanar(left: left, right: right, frames: frames)
  }
}

guard procStatus == noErr, let proc = ioProcID else {
  fputs("error: AudioDeviceCreateIOProcIDWithBlock failed (\(procStatus))\n", stderr)
  cleanup()
  exit(4)
}

let startStatus = AudioDeviceStart(aggID, proc)
guard startStatus == noErr else {
  fputs("error: AudioDeviceStart failed (\(startStatus))\n", stderr)
  cleanup()
  exit(5)
}

// Stream 30 fps analysis lines to stdout until stopped or parent closes pipe.
while running {
  let line = analyzer.snapshotLine() + "\n"
  let ok = line.withCString { ptr -> Bool in
    let len = strlen(ptr)
    return Darwin.write(STDOUT_FILENO, ptr, len) == len
  }
  if !ok {
    break
  }
  usleep(33_333)
}

cleanup()
