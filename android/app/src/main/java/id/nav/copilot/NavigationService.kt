package id.nav.copilot

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.*

/**
 * Foreground location service with speed/distance-adaptive GPS polling:
 * - 3000 ms when > 500 m from the next maneuver (battery saver)
 * - 1000 ms with PRIORITY_HIGH_ACCURACY when <= 400 m or off-route
 */
class NavigationService : Service() {
    inner class LocalBinder : Binder() {
        fun service(): NavigationService = this@NavigationService
    }

    private val binder = LocalBinder()
    private lateinit var fused: FusedLocationProviderClient
    private lateinit var notifMgr: NotificationManager
    private var currentIntervalMs = 3000L
    private var tracking = false
    var onLocation: ((GpsFix) -> Unit)? = null

    private val callback = object : LocationCallback() {
        override fun onLocationResult(res: LocationResult) {
            val loc = res.lastLocation ?: return
            onLocation?.invoke(
                GpsFix(
                    lat = loc.latitude,
                    lng = loc.longitude,
                    speedMps = if (loc.hasSpeed()) loc.speed.toDouble() else 0.0,
                    heading = if (loc.hasBearing()) loc.bearing.toDouble() else 0.0,
                    accuracy = if (loc.hasAccuracy()) loc.accuracy.toDouble() else 10.0,
                )
            )
        }
    }

    override fun onCreate() {
        super.onCreate()
        fused = LocationServices.getFusedLocationProviderClient(this)
        notifMgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(CHANNEL_ID, "Navigasi Aktif", NotificationManager.IMPORTANCE_LOW)
            notifMgr.createNotificationChannel(ch)
        }
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopTracking()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        startForeground(NOTIF_ID, buildNotification("Navigasi aktif", "Memantau rute..."))
        startTracking(3000L)
        return START_STICKY
    }

    fun updateNotification(title: String, body: String) {
        notifMgr.notify(NOTIF_ID, buildNotification(title, body))
    }

    fun updateAdaptiveInterval(distToNextMeters: Double, offMeters: Double) {
        val target = if (distToNextMeters <= 400.0 || offMeters > 20.0) 1000L else 3000L
        if (target != currentIntervalMs && tracking) {
            startTracking(target)
        }
    }

    private fun startTracking(intervalMs: Long) {
        val fine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!fine && !coarse) return

        currentIntervalMs = intervalMs
        fused.removeLocationUpdates(callback)
        val priority = if (intervalMs <= 1000L) Priority.PRIORITY_HIGH_ACCURACY else Priority.PRIORITY_BALANCED_POWER_ACCURACY
        val req = LocationRequest.Builder(priority, intervalMs)
            .setMinUpdateIntervalMillis(intervalMs / 2)
            .build()
        fused.requestLocationUpdates(req, callback, Looper.getMainLooper())
        tracking = true
    }

    private fun stopTracking() {
        if (tracking) {
            fused.removeLocationUpdates(callback)
            tracking = false
        }
    }

    private fun buildNotification(title: String, body: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_nav)
            .setContentTitle(title)
            .setContentText(body)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()
    }

    override fun onDestroy() {
        stopTracking()
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL_ID = "nav_active"
        private const val NOTIF_ID = 1001
        const val ACTION_STOP = "id.nav.copilot.STOP"
    }
}
