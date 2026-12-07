package dev.voicemate.audio

import android.content.Context
import android.media.*
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.ArrayDeque
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.sqrt

private const val RATE = 24000

class VoiceAudioModule : Module() {
  private val lock = Any()
  private var capture: AudioRecord? = null
  private var track: AudioTrack? = null
  private var manager: AudioManager? = null
  private var focusListener: AudioManager.OnAudioFocusChangeListener? = null
  private var oldMode = AudioManager.MODE_NORMAL
  private var oldSpeaker = false
  private var routed = false
  private var deviceCallback: AudioDeviceCallback? = null
  private var echo: AcousticEchoCanceler? = null
  private var noise: NoiseSuppressor? = null
  private val pending = ArrayDeque<ByteBuffer>()
  private var reply = ""
  private var written = 0L
  private var draining = false
  private var reportedPlayback = false
  private var muted = false
  private val pump = Executors.newSingleThreadScheduledExecutor()
  private var ticker: java.util.concurrent.ScheduledFuture<*>? = null

  override fun definition() = ModuleDefinition {
    Name("VoiceAudio")
    Events("frame", "finished", "playbackStart", "audioError")
    Function("start") { synchronized(lock) { startAudio() } }
    Function("route") { synchronized(lock) { outputRoute() } }
    Function("toggleRoute") { synchronized(lock) { toggleRoute() } }
    Function("mute") { on: Boolean -> synchronized(lock) { muted = on } }
    Function("enqueue") { id: String, data: String ->
      synchronized(lock) {
        if (reply != id) {
          clearQueue()
          reply = id
        }
        pending.addLast(ByteBuffer.wrap(Base64.decode(data, Base64.DEFAULT)))
      }
    }
    Function("done") { id: String ->
      synchronized(lock) {
        if (reply.isEmpty()) reply = id
        if (reply == id) draining = true
      }
    }
    Function("clear") { synchronized(lock) { clearQueue() } }
    Function("stop") { synchronized(lock) { stopAudio() } }
    OnDestroy {
      synchronized(lock) { stopAudio() }
      pump.shutdownNow()
    }
  }

  @Suppress("DEPRECATION")
  private fun outputRoute(): String {
    val am = manager ?: return "system"
    val type = if (Build.VERSION.SDK_INT >= 31) am.communicationDevice?.type else track?.routedDevice?.type
    return when (type) {
      AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> if (am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any {
        it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }) "speaker" else "system"
      AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "receiver"
      AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
      AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
      AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLE_HEADSET -> "headset"
      else -> "system"
    }
  }

  @Suppress("DEPRECATION")
  private fun toggleRoute() {
    val am = manager ?: return
    val route = outputRoute()
    if (route != "receiver" && route != "speaker") return
    val speaker = route == "receiver"
    if (Build.VERSION.SDK_INT >= 31) {
      val type = if (speaker) AudioDeviceInfo.TYPE_BUILTIN_SPEAKER else AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
      val device = am.availableCommunicationDevices.firstOrNull { it.type == type }
      check(device != null && am.setCommunicationDevice(device)) { "暂时无法切换输出" }
      routed = true
    } else am.isSpeakerphoneOn = speaker
  }

  @Suppress("MissingPermission", "DEPRECATION")
  private fun startAudio() {
    stopAudio()
    val ctx = requireNotNull(appContext.reactContext)
    val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    manager = am
    oldMode = am.mode
    oldSpeaker = am.isSpeakerphoneOn
    try {
      val listener = object : AudioManager.OnAudioFocusChangeListener {
        override fun onAudioFocusChange(change: Int) {
          if (change != AudioManager.AUDIOFOCUS_LOSS && change != AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) return
          synchronized(lock) {
            if (focusListener !== this) return
            stopAudio()
            sendEvent("audioError", mapOf("message" to "系统已中断音频，返回后可查看原话或重新接通。"))
          }
        }
      }
      focusListener = listener
      check(am.requestAudioFocus(listener, AudioManager.STREAM_VOICE_CALL,
        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { "音频正在被系统占用，请稍后再试。" }
      am.mode = AudioManager.MODE_IN_COMMUNICATION
      val hasHeadset =
        am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any {
          it.type in
            listOf(
              AudioDeviceInfo.TYPE_WIRED_HEADSET,
              AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
              AudioDeviceInfo.TYPE_USB_HEADSET,
              AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
              AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
              AudioDeviceInfo.TYPE_BLE_HEADSET,
            )
        }
      if (!hasHeadset) {
        if (Build.VERSION.SDK_INT >= 31) {
          am.availableCommunicationDevices
            .firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            ?.let { routed = am.setCommunicationDevice(it) }
        } else am.isSpeakerphoneOn = true
      }
      val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) {
          if (added.none { it.isSink && it.type in listOf(AudioDeviceInfo.TYPE_WIRED_HEADSET,
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET,
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
            AudioDeviceInfo.TYPE_BLE_HEADSET) }) return
          synchronized(lock) {
            if (deviceCallback !== this) return
            if (Build.VERSION.SDK_INT >= 31 && routed) {
              am.clearCommunicationDevice()
              routed = false
            } else if (Build.VERSION.SDK_INT < 31) am.isSpeakerphoneOn = false
          }
        }
      }
      am.registerAudioDeviceCallback(devices, null)
      deviceCallback = devices
      val rate =
        listOf(RATE, 48000).firstOrNull {
          AudioRecord.getMinBufferSize(
            it,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
          ) > 0
        } ?: error("设备不支持单声道 PCM 采音")
      val rec =
        AudioRecord(
          MediaRecorder.AudioSource.VOICE_COMMUNICATION,
          rate,
          AudioFormat.CHANNEL_IN_MONO,
          AudioFormat.ENCODING_PCM_16BIT,
          max(
            rate / 5,
            AudioRecord.getMinBufferSize(
              rate,
              AudioFormat.CHANNEL_IN_MONO,
              AudioFormat.ENCODING_PCM_16BIT,
            ),
          ),
        )
      capture = rec
      check(rec.state == AudioRecord.STATE_INITIALIZED) { "麦克风初始化失败" }
      if (AcousticEchoCanceler.isAvailable())
        echo = AcousticEchoCanceler.create(rec.audioSessionId)?.apply { enabled = true }
      if (NoiseSuppressor.isAvailable())
        noise = NoiseSuppressor.create(rec.audioSessionId)?.apply { enabled = true }
      track =
        AudioTrack.Builder()
          .setAudioAttributes(
            AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
              .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
              .build()
          )
          .setAudioFormat(
            AudioFormat.Builder()
              .setSampleRate(RATE)
              .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
              .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
              .build()
          )
          .setBufferSizeInBytes(
            max(
              4800,
              AudioTrack.getMinBufferSize(
                RATE,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
              ),
            )
          )
          .setTransferMode(AudioTrack.MODE_STREAM)
          .build()
      if (Build.VERSION.SDK_INT >= 31) track?.setStartThresholdInFrames(RATE / 50)
      rec.startRecording()
      muted = false
      Thread({ captureLoop(rec, rate) }, "voicemate-mic").start()
      ticker =
        pump.scheduleWithFixedDelay(
          {
            synchronized(lock) {
              try {
                feedSpeaker()
              } catch (_: Exception) {
                if (capture != null) sendEvent("audioError", mapOf("message" to "扬声器已断开"))
              }
            }
          },
          0,
          5,
          TimeUnit.MILLISECONDS,
        )
    } catch (e: Exception) {
      stopAudio()
      throw e
    }
  }

  private fun captureLoop(rec: AudioRecord, rate: Int) {
    val input = ShortArray(rate / 50)
    val step = rate / RATE
    try {
      while (synchronized(lock) { capture === rec }) {
        val count = rec.read(input, 0, input.size)
        if (count <= 0) {
          if (synchronized(lock) { capture === rec }) error("录音中断")
          return
        }
        val pcm = ByteBuffer.allocate(count / step * 2).order(ByteOrder.LITTLE_ENDIAN)
        var energy = 0.0
        for (i in 0 until count / step) {
          val v =
            if (step == 2) (input[2 * i].toInt() + input[2 * i + 1].toInt()) / 2
            else input[i].toInt()
          pcm.putShort(v.toShort())
          energy += (v / 32768.0) * (v / 32768.0)
        }
        synchronized(lock) {
          if (capture === rec && !muted)
            sendEvent(
              "frame",
              mapOf(
                "chunk" to Base64.encodeToString(pcm.array(), Base64.NO_WRAP),
                "level" to sqrt(energy / max(1, count / step)),
              ),
            )
        }
      }
    } catch (_: Exception) {
      synchronized(lock) {
        if (capture === rec) sendEvent("audioError", mapOf("message" to "麦克风采集已中断"))
      }
    }
  }

  private fun feedSpeaker() {
    val player = track ?: return
    while (pending.isNotEmpty()) {
      val b = pending.first
      if (player.playState != AudioTrack.PLAYSTATE_PLAYING) player.play()
      val n = player.write(b, b.remaining(), AudioTrack.WRITE_NON_BLOCKING)
      check(n >= 0) { "播放失败" }
      if (n == 0) break
      written += n / 2
      if (!b.hasRemaining()) pending.removeFirst()
    }
    val played = minOf(written, heard())
    if (!reportedPlayback && played > 0) {
      reportedPlayback = true
      sendEvent("playbackStart", mapOf("id" to reply, "elapsedMs" to played * 1000.0 / RATE))
    }
    if (draining && pending.isEmpty() && played >= written) {
      val id = reply
      clearQueue()
      sendEvent("finished", mapOf("id" to id))
    }
  }

  private fun heard() = (track?.playbackHeadPosition?.toLong() ?: 0L) and 0xffffffffL

  private fun clearQueue(): Int {
    val ms = (minOf(written, heard()) * 1000 / RATE).toInt()
    track?.let {
      if (it.playState == AudioTrack.PLAYSTATE_PLAYING) it.pause()
      it.flush()
    }
    written = 0
    reportedPlayback = false
    reply = ""
    draining = false
    pending.clear()
    return ms
  }

  @Suppress("DEPRECATION")
  private fun stopAudio() {
    ticker?.cancel(false)
    ticker = null
    val rec = capture
    capture = null
    runCatching { rec?.stop() }
    echo?.release()
    echo = null
    noise?.release()
    noise = null
    rec?.release()
    clearQueue()
    track?.release()
    track = null
    manager?.let {
      val listener = focusListener
      focusListener = null
      if (listener != null) it.abandonAudioFocus(listener)
      deviceCallback?.let { callback -> it.unregisterAudioDeviceCallback(callback) }
      deviceCallback = null
      if (routed && Build.VERSION.SDK_INT >= 31) it.clearCommunicationDevice()
      else if (Build.VERSION.SDK_INT < 31) it.isSpeakerphoneOn = oldSpeaker
      it.mode = oldMode
    }
    routed = false
    manager = null
  }
}
