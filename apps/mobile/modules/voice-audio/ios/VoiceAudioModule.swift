import AVFoundation
import UIKit
import ExpoModulesCore

public final class VoiceAudioModule: Module {
  private let queue = DispatchQueue(label: "dev.voicemate.speaker")
  private let micLock = NSLock()
  private var capturing = false
  private var micEpoch = 0
  private var muted = false
  private var engine: AVAudioEngine?
  private let player = AVAudioPlayerNode()
  private let format = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
  private var reply = ""
  private var epoch = 0
  private var scheduled: Int64 = 0
  private var completed: Int64 = 0
  private var draining = false
  private var observer: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("VoiceAudio")
    Events("frame", "finished", "playbackStart", "audioError")
    Function("start") { try self.queue.sync { try self.startAudio() } }
    Function("route") { self.queue.sync { self.outputRoute() } }
    Function("toggleRoute") {
      try self.queue.sync {
        let route = self.outputRoute()
        if route == "receiver" || route == "speaker" {
          try AVAudioSession.sharedInstance().overrideOutputAudioPort(route == "receiver" ? .speaker : .none)
        }
      }
    }
    Function("mute") { (on: Bool) in
      self.micLock.lock()
      self.muted = on
      self.micEpoch += 1
      self.micLock.unlock()
    }
    Function("enqueue") { (id: String, chunk: String) in self.queue.sync { self.enqueue(id, chunk) }
    }
    Function("done") { (id: String) in
      self.queue.sync {
        if self.reply.isEmpty { self.reply = id }
        if self.reply == id {
          self.draining = true
          self.finishIfPlayed()
        }
      }
    }
    Function("clear") { self.queue.sync { self.clearQueue() } }
    Function("stop") { self.queue.sync { self.stopAudio() } }
    OnDestroy { self.queue.sync { self.stopAudio() } }
  }

  private func startAudio() throws {
    stopAudio()
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(
        .playAndRecord, mode: .voiceChat, options: [.allowBluetooth])
      try session.setPreferredIOBufferDuration(0.02)
      try session.setActive(true)
      if outputRoute() == "receiver" { try session.overrideOutputAudioPort(.speaker) }
      let engine = AVAudioEngine()
      let input = engine.inputNode
      try input.setVoiceProcessingEnabled(true)
      let hardware = input.outputFormat(forBus: 0)
      guard hardware.sampleRate > 0, let converter = AVAudioConverter(from: hardware, to: format)
      else {
        throw NSError(
          domain: "VoiceAudio", code: 1, userInfo: [NSLocalizedDescriptionKey: "没有可用麦克风"])
      }
      engine.attach(player)
      engine.connect(player, to: engine.mainMixerNode, format: format)
      var tail: [Int16] = []
      var frameEpoch = -1
      input.installTap(
        onBus: 0, bufferSize: AVAudioFrameCount(hardware.sampleRate * 0.02), format: hardware
      ) { [weak self] buffer, _ in
        self?.capture(buffer, converter, &tail, &frameEpoch)
      }
      self.engine = engine
      micLock.lock()
      capturing = true
      muted = false
      micLock.unlock()
      try engine.start()
      observer = NotificationCenter.default.addObserver(
        forName: AVAudioSession.interruptionNotification, object: session, queue: nil
      ) { [weak self] note in
        if (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt)
          == AVAudioSession.InterruptionType.began.rawValue
        {
          self?.sendEvent("audioError", ["message": "系统音频被占用，请重新拨号。"])
        }
      }
    } catch {
      stopAudio()
      throw error
    }
  }

  private func capture(
    _ input: AVAudioPCMBuffer, _ converter: AVAudioConverter, _ tail: inout [Int16],
    _ frameEpoch: inout Int
  ) {
    micLock.lock()
    let active = capturing && !muted
    let generation = micEpoch
    micLock.unlock()
    if generation != frameEpoch {
      tail.removeAll(keepingCapacity: true)
      frameEpoch = generation
    }
    guard active else { return }
    let capacity =
      AVAudioFrameCount(ceil(Double(input.frameLength) * 24000 / input.format.sampleRate)) + 16
    guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
    var consumed = false
    var error: NSError?
    let status = converter.convert(to: output, error: &error) { _, flag in
      if consumed {
        flag.pointee = .noDataNow
        return nil
      }
      consumed = true
      flag.pointee = .haveData
      return input
    }
    guard status != .error, let channel = output.floatChannelData?[0], output.frameLength > 0 else {
      return
    }
    for i in 0..<Int(output.frameLength) {
      let value = min(1, max(-1, channel[i]))
      tail.append(Int16(value * 32767).littleEndian)
      if tail.count == 480 {
        let energy = tail.reduce(Float(0)) { sum, sample in
          let amplitude = Float(Int16(littleEndian: sample)) / 32768
          return sum + amplitude * amplitude
        }
        let encoded = tail.withUnsafeBytes { Data($0).base64EncodedString() }
        sendEvent("frame", ["chunk": encoded, "level": sqrt(energy / 480)])
        tail.removeAll(keepingCapacity: true)
      }
    }
  }

  private func outputRoute() -> String {
    guard let port = AVAudioSession.sharedInstance().currentRoute.outputs.first else { return "system" }
    switch port.portType {
    case .builtInReceiver: return "receiver"
    case .builtInSpeaker: return UIDevice.current.userInterfaceIdiom == .phone ? "speaker" : "system"
    case .headphones, .bluetoothA2DP, .bluetoothHFP, .bluetoothLE, .usbAudio: return "headset"
    default: return "system"
    }
  }

  private func enqueue(_ id: String, _ chunk: String) {
    guard engine?.isRunning == true, let data = Data(base64Encoded: chunk), data.count >= 2 else {
      return
    }
    if reply != id {
      _ = clearQueue()
      reply = id
    }
    let count = data.count / 2
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
      let out = buffer.floatChannelData?[0]
    else { return }
    buffer.frameLength = AVAudioFrameCount(count)
    data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
      for i in 0..<count {
        out[i] =
          Float(Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)))
          / 32768
      }
    }
    let generation = epoch
    let firstBuffer = scheduled == 0
    scheduled += Int64(count)
    player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
      self?.queue.async { [weak self] in
        guard let self, self.epoch == generation else { return }
        if firstBuffer {
          self.sendEvent("playbackStart", ["id": id, "elapsedMs": Double(count) / 24.0])
        }
        self.completed += Int64(count)
        self.finishIfPlayed()
      }
    }
    if !player.isPlaying { player.play() }
  }
  private func finishIfPlayed() {
    guard draining, completed >= scheduled else { return }
    let id = reply
    _ = clearQueue()
    sendEvent("finished", ["id": id])
  }
  private func clearQueue() -> Int {
    var heard = completed
    if player.isPlaying, let now = player.lastRenderTime,
      let pos = player.playerTime(forNodeTime: now)
    {
      heard = max(heard, Int64(Double(pos.sampleTime) * 24000 / pos.sampleRate))
    }
    let ms = Int(min(scheduled, heard) * 1000 / 24000)
    epoch += 1
    if player.engine != nil { player.stop() }
    scheduled = 0
    completed = 0
    draining = false
    reply = ""
    return ms
  }
  private func stopAudio() {
    if let observer {
      NotificationCenter.default.removeObserver(observer)
      self.observer = nil
    }
    micLock.lock()
    capturing = false
    micLock.unlock()
    _ = clearQueue()
    if let engine {
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
      engine.detach(player)
    }
    self.engine = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
