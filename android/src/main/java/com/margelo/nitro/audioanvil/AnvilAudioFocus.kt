package com.margelo.nitro.audioanvil

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.AudioRecordingConfiguration
import android.os.Build
import android.os.Handler
import android.util.Log
import java.util.concurrent.Executor

/**
 * Holds audio focus while recording and turns "our capture got silenced" (call, other app)
 * and input device changes into callbacks on the recorder's thread.
 *
 * Signal sources per API level:
 *   • Q+ (10+): onRecordingConfigChanged.isClientSilenced tells us when we got silenced
 *     by another app taking the mic. This is the accurate BEGAN signal.
 *   • Pre-Q: focus LOSS/LOSS_TRANSIENT is the only BEGAN signal.
 *
 *   • For ENDED, two sources:
 *     - focus GAIN, on all API levels. Calls and most voice apps take focus with a
 *       transient request, and Android hands it back with GAIN when they finish.
 *     - Q+: the mic becomes free again (no other app has an active recording and the
 *       audio mode is back to normal). Covers apps that record without taking focus,
 *       such as voice-note recorders.
 *     - S+ (12+): the audio mode returning to MODE_NORMAL (OnModeChangedListener) when a
 *       call or VoIP call hangs up triggers the same "is the mic free" check. Some dialers
 *       never hand focus back with GAIN; this catches the call ending anyway.
 *
 * An interruption does NOT release anything here. The recorder stops its own capture,
 * but the focus request and both callbacks stay registered, because they are what
 * delivers ENDED. Releasing them on BEGAN (the old behaviour) meant ENDED could never
 * arrive and auto-resume never ran. Only `release()` (pause, stop, failure) drops them.
 */
internal class AnvilAudioFocus(context: Context, private val handler: Handler) {
  private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private var focusRequest: AudioFocusRequest? = null
  private var audioSessionId = 0
  private var interrupted = false
  private var deviceCallbackPrimed = false
  /** Focus requested and callbacks registered. `acquire` is idempotent while this is set. */
  private var holding = false
  /** Focus was taken from us and not yet given back. */
  private var focusLost = false
  private val micFreeCheck = Runnable { confirmMicFree() }
  /** Runs listener callbacks on the recorder thread, like every other callback here. */
  private val handlerExecutor = Executor { command -> handler.post(command) }
  /** API 31+ only; typed as Any so the class still loads on older versions. */
  private var modeListener: Any? = null

  var onInterruptionBegan: ((AnvilInterruptionReason) -> Unit)? = null
  var onInterruptionEnded: ((Boolean) -> Unit)? = null
  var onRouteChanged: ((RouteChangeReason, String) -> Unit)? = null

  private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
    Log.i("AnvilAudioFocus", "focus change: $change (interrupted=$interrupted)")
    when (change) {
      AudioManager.AUDIOFOCUS_LOSS,
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
        focusLost = true
        // On Q+ the recording callback is the accurate BEGAN signal because it
        // catches cases where we're silenced without a formal focus loss.
        // Below Q, focus loss is our only BEGAN signal.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
          began(currentReason())
        }
        // On Q+ we still return here — don't double-fire began.
      }
      AudioManager.AUDIOFOCUS_GAIN -> {
        focusLost = false
        // Focus GAIN is the reliable ENDED signal on ALL API levels. The
        // recording callback doesn't fire with isClientSilenced=false because
        // the capture loop is already stopped.
        ended()
      }
    }
  }

  private val recordingCallback = object : AudioManager.AudioRecordingCallback() {
    override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
      if (interrupted) {
        // Our own capture is stopped. Once nobody else is recording either, the mic is
        // free; confirm after a short settle so a recorder that is restarting does not
        // count as gone.
        if (configs.isEmpty()) {
          handler.removeCallbacks(micFreeCheck)
          handler.postDelayed(micFreeCheck, MIC_FREE_SETTLE_MS)
        } else {
          handler.removeCallbacks(micFreeCheck)
        }
        return
      }
      val mine = configs.firstOrNull { it.clientAudioSessionId == audioSessionId } ?: return
      if (mine.isClientSilenced) {
        began(currentReason())
      }
    }
  }

  private val deviceCallback = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) {
      // The first callback after registration lists the devices already connected — not a change.
      if (!deviceCallbackPrimed) {
        deviceCallbackPrimed = true
        return
      }
      val input = added.firstOrNull { it.isSource } ?: return
      onRouteChanged?.invoke(RouteChangeReason.CONNECTED, input.productName.toString())
    }

    override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) {
      val input = removed.firstOrNull { it.isSource } ?: return
      onRouteChanged?.invoke(RouteChangeReason.DISCONNECTED, input.productName.toString())
    }
  }

  fun acquire(sessionId: Int) {
    audioSessionId = sessionId
    interrupted = false
    handler.removeCallbacks(micFreeCheck)
    // Resuming after an interruption: the callbacks were kept, so they are not registered
    // again (that would deliver every event twice). Focus is asked for again only if it
    // was taken and never returned, so later interruptions are still reported.
    if (holding) {
      if (focusLost) requestFocus()
      return
    }
    deviceCallbackPrimed = false
    requestFocus()
    audioManager.registerAudioRecordingCallback(recordingCallback, handler)
    audioManager.registerAudioDeviceCallback(deviceCallback, handler)
    registerModeListener()
    holding = true
  }

  private fun registerModeListener() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || modeListener != null) return
    val listener = AudioManager.OnModeChangedListener { mode ->
      if (interrupted && mode == AudioManager.MODE_NORMAL) {
        handler.removeCallbacks(micFreeCheck)
        handler.postDelayed(micFreeCheck, MIC_FREE_SETTLE_MS)
      }
    }
    try {
      audioManager.addOnModeChangedListener(handlerExecutor, listener)
      modeListener = listener
    } catch (e: RuntimeException) {
      Log.w("AnvilAudioFocus", "mode listener unavailable: ${e.message}")
    }
  }

  private fun unregisterModeListener() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    val listener = modeListener as? AudioManager.OnModeChangedListener ?: return
    modeListener = null
    try {
      audioManager.removeOnModeChangedListener(listener)
    } catch (_: RuntimeException) {
    }
  }

  private fun requestFocus() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      // Asking again after a loss: drop the old request first so only one is outstanding.
      focusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
      // Use USAGE_VOICE_COMMUNICATION + AUDIOFOCUS_GAIN_TRANSIENT. Two changes
      // from the previous version:
      //   1. USAGE_MEDIA → USAGE_VOICE_COMMUNICATION so the OS knows we're a
      //      microphone client, not media playback. Improves cooperation with
      //      calls and voice assistants.
      //   2. AUDIOFOCUS_GAIN → AUDIOFOCUS_GAIN_TRANSIENT. TRANSIENT means "I
      //      want focus but I know I might have to yield it and come back."
      //      Without TRANSIENT, WhatsApp's own AUDIOFOCUS_GAIN request
      //      permanently supplants us and we never get a GAIN callback when
      //      it's done.
      //   3. setAcceptsDelayedFocusGain(true) — critical. Tells the OS "if
      //      focus isn't available right now (another app has it), grant it
      //      to me when possible." Without this, in-progress calls block us
      //      from acquiring focus at all.
      val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
      val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(attributes)
        .setAcceptsDelayedFocusGain(true)
        .setOnAudioFocusChangeListener(focusListener, handler)
        .build()
      val result = audioManager.requestAudioFocus(request)
      Log.i("AnvilAudioFocus", "requestAudioFocus result=$result")
      focusRequest = request
      // DELAYED or FAILED (Android 17 refuses it from the background without a foreground
      // service): we do not hold focus yet; a GAIN callback will clear this when we do.
      focusLost = result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    } else {
      @Suppress("DEPRECATION")
      val result = audioManager.requestAudioFocus(
        focusListener,
        AudioManager.STREAM_VOICE_CALL,
        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
      )
      focusLost = result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }
  }

  fun release() {
    handler.removeCallbacks(micFreeCheck)
    if (!holding) {
      interrupted = false
      return
    }
    holding = false
    focusLost = false
    audioManager.unregisterAudioRecordingCallback(recordingCallback)
    audioManager.unregisterAudioDeviceCallback(deviceCallback)
    unregisterModeListener()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      focusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
      focusRequest = null
    } else {
      @Suppress("DEPRECATION")
      audioManager.abandonAudioFocus(focusListener)
    }
    interrupted = false
  }

  private fun currentReason(): AnvilInterruptionReason {
    return when (audioManager.mode) {
      AudioManager.MODE_IN_CALL, AudioManager.MODE_IN_COMMUNICATION, AudioManager.MODE_RINGTONE -> AnvilInterruptionReason.CALL
      else -> AnvilInterruptionReason.FOCUS
    }
  }

  /** A phone or VoIP call owns the audio right now. */
  fun isInCall(): Boolean = audioManager.mode != AudioManager.MODE_NORMAL

  private fun confirmMicFree() {
    if (!interrupted || !holding) return
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    if (audioManager.activeRecordingConfigurations.isNotEmpty()) return
    // During a call the telephony path does not show up as a recording, so an empty list
    // proves nothing; wait for focus GAIN instead.
    if (audioManager.mode != AudioManager.MODE_NORMAL) return
    Log.i("AnvilAudioFocus", "mic free again")
    ended()
  }

  private fun began(reason: AnvilInterruptionReason) {
    if (interrupted) return
    interrupted = true
    Log.i("AnvilAudioFocus", "began: $reason")
    onInterruptionBegan?.invoke(reason)
  }

  private fun ended() {
    if (!interrupted) return
    interrupted = false
    Log.i("AnvilAudioFocus", "ended: shouldResume=true")
    onInterruptionEnded?.invoke(true)
  }

  private companion object {
    const val MIC_FREE_SETTLE_MS = 750L
  }
}
