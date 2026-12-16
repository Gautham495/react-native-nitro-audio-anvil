package com.margelo.nitro.audioanvil

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log

/**
 * Microphone foreground service that keeps the process alive while recording in the background.
 * The recorder owns the microphone; this service is only the keep-alive token and notification.
 */
class AnvilRecordingService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Recording"
    val text = intent?.getStringExtra(EXTRA_TEXT) ?: ""
    val notification = buildNotification(title, text)
    try {
      // FOREGROUND_SERVICE_TYPE_MICROPHONE exists from API 30 (Android 11), where the
      // while-in-use microphone rule starts; API 29 and below take the 2-argument form.
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (e: RuntimeException) {
      // SecurityException (RECORD_AUDIO not granted, or the app is not allowed a
      // microphone service right now) or ForegroundServiceStartNotAllowedException.
      // Uncaught, either one kills the app. The recorder checks both before starting
      // the service, so reaching this means the state changed in between.
      Log.e("AnvilRecordingService", "startForeground refused: ${e.message}")
      stopSelf()
      return START_NOT_STICKY
    }
    acquireWakeLock()
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
    super.onDestroy()
  }

  private fun acquireWakeLock() {
    if (wakeLock != null) return
    val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
    val lock = powerManager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "anvil:recording")
    // Bounded so a service that is somehow never stopped cannot hold the CPU forever.
    // Far longer than any recording; AudioRecord also keeps the device awake on its own.
    lock.acquire(WAKE_LOCK_TIMEOUT_MS)
    wakeLock = lock
  }

  private fun buildNotification(title: String, text: String): Notification {
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(CHANNEL_ID, "Recording", NotificationManager.IMPORTANCE_LOW)
      (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(channel)
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    builder
      .setContentTitle(title)
      .setContentText(text)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setOngoing(true)
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    if (launch != null) {
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      builder.setContentIntent(PendingIntent.getActivity(this, 0, launch, flags))
    }
    return builder.build()
  }

  companion object {
    private const val NOTIFICATION_ID = 0xA471
    private const val CHANNEL_ID = "anvil-recording"
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_TEXT = "text"

    private const val WAKE_LOCK_TIMEOUT_MS = 12L * 60 * 60 * 1000

    fun start(context: Context, title: String, text: String) {
      val intent = Intent(context, AnvilRecordingService::class.java)
        .putExtra(EXTRA_TITLE, title)
        .putExtra(EXTRA_TEXT, text)
      val started = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      } catch (e: IllegalStateException) {
        // ForegroundServiceStartNotAllowedException (API 31+) extends IllegalStateException.
        throw AnvilException(
          RecorderErrorCode.STATE,
          "Android refused to start the recording service (app in background?): ${e.message}"
        )
      } catch (e: SecurityException) {
        throw AnvilException(
          RecorderErrorCode.PERMISSION,
          "Android refused to start the recording service: ${e.message}"
        )
      }
      // null = the service is not in the merged manifest. Recording would start, then be
      // silenced the moment the app leaves the screen. Refuse to start instead.
      if (started == null) {
        throw AnvilException(
          RecorderErrorCode.STATE,
          "AnvilRecordingService is not declared in the merged AndroidManifest. Background " +
            "recording cannot work. Check that a manifest merge rule or Expo's " +
            "android.blockedPermissions did not remove it."
        )
      }
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, AnvilRecordingService::class.java))
    }
  }
}
