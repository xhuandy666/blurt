import AVFoundation
import ExpoModulesCore

public final class VoiceProbeModule: Module {
  private var engine: AVAudioEngine?
  private var player: AVAudioPlayerNode?
  private var level: Float = 0
  private let lock = NSLock()

  public func definition() -> ModuleDefinition {
    Name("VoiceProbe")
    AsyncFunction("start") { () async throws in
      let audio = AVAudioSession.sharedInstance()
      let allowed = await withCheckedContinuation { continuation in
        audio.requestRecordPermission { continuation.resume(returning: $0) }
      }
      guard allowed else { throw NSError(domain: "MicrophonePermission", code: 1) }
      try await MainActor.run { try self.startAudio() }
    }
    Function("play") { self.scheduleTone() }
    Function("interrupt") { self.player?.stop() }
    Function("stop") { self.stopAudio() }
    Function("rms") { () -> Double in
      self.lock.lock()
      defer { self.lock.unlock() }
      return Double(self.level)
    }
    OnDestroy { self.stopAudio() }
  }

  private func startAudio() throws {
    stopAudio()
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker])
      try session.setActive(true)
      let engine = AVAudioEngine()
      let player = AVAudioPlayerNode()
      let input = engine.inputNode
      try input.setVoiceProcessingEnabled(true)
      let format = input.outputFormat(forBus: 0)
      guard format.sampleRate > 0, format.channelCount > 0 else {
        throw NSError(domain: "MicrophoneUnavailable", code: 2)
      }
      engine.attach(player)
      engine.connect(player, to: engine.mainMixerNode, format: toneFormat)
      input.installTap(onBus: 0, bufferSize: 480, format: nil) { [weak self] buffer, _ in
        guard let self, let data = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
        let count = Int(buffer.frameLength)
        var sum: Float = 0
        for i in 0..<count { sum += data[i] * data[i] }
        self.lock.lock()
        self.level = sqrt(sum / Float(count))
        self.lock.unlock()
      }
      self.engine = engine
      self.player = player
      try engine.start()
    } catch {
      stopAudio()
      throw error
    }
  }

  private let toneFormat = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
  private func scheduleTone() {
    guard engine?.isRunning == true, let player else { return }
    player.stop()
    for _ in 0..<20 {
      guard let buffer = AVAudioPCMBuffer(pcmFormat: toneFormat, frameCapacity: 2400),
            let samples = buffer.floatChannelData?[0] else { return }
      buffer.frameLength = 2400
      for i in 0..<2400 { samples[i] = 0.08 * sin(2 * .pi * 440 * Float(i) / 24000) }
      player.scheduleBuffer(buffer)
    }
    player.play()
  }

  private func stopAudio() {
    player?.stop()
    engine?.inputNode.removeTap(onBus: 0)
    engine?.stop()
    player = nil
    engine = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
