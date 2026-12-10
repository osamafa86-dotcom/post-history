package net.palpost.library.upload

import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import net.palpost.library.PostHistoryApp
import net.palpost.library.core.upload.UnmeteredWait

/**
 * Android 10–13: a `dataSync` foreground service with no system time limit (the six-hour cap applies to
 * apps targeting Android 15+ running on Android 15+, where the job above is used instead). What ends it
 * early on these devices is the manufacturer's task killer, which the onboarding screen addresses.
 *
 * Under «Wi‑Fi only», a run stopped by a metered network (or none) leaves the service waiting, not ended: a callback on the default
 * network resumes the queue when it is unmetered again, as the job's network constraint does on Android 14+ (ADR 0061, amendment of
 * 2026-12-10). The callback lives as long as the wait, and never past the service.
 */
class UploadForegroundService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var work: Job? = null
    /** A run is going and reads [again] before it ends (main thread only). */
    private var running = false
    /** A start that came while a run was going (main thread only): the run goes once more before the service stops. */
    private var again = false
    private var lastStartId = 0

    private val main = Handler(Looper.getMainLooper())
    private val connectivity by lazy { getSystemService(ConnectivityManager::class.java) }
    private val unmetered = UnmeteredWait { main.post { resumeFromWait() } }
    /** Registered while the service waits for an unmetered network (main thread only). */
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        UploadNotifications.ensureChannels(this)
        startForeground(UploadNotifications.PROGRESS_ID, UploadNotifications.progress(this, 0, 0, null), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        lastStartId = startId
        // A start (a send, the app opened, «Wi‑Fi only» turned off) runs the queue now: no wait goes on behind it.
        stopWaiting()
        // A send made during a run starts the service again: the run takes it (it reads the queue after every pass), and a start
        // that lands after its last read makes it go once more instead of the service stopping with the row left behind.
        if (running) { again = true; return START_STICKY }
        launchRun()
        return START_STICKY
    }

    /** Main thread. */
    private fun launchRun() {
        val container = (application as PostHistoryApp).container
        running = true
        work = scope.launch {
            val nm = getSystemService(android.app.NotificationManager::class.java)
            do {
                withContext(Dispatchers.Main) { again = false }
                val remaining = UploadRunner(this@UploadForegroundService, container).runAll(shouldStop = { !isActive }) { done, total, percent, timeLeft ->
                    if (isActive) nm.notify(UploadNotifications.PROGRESS_ID, UploadNotifications.progress(this@UploadForegroundService, done, total, percent, timeLeft))
                }
                // On the main thread, as onStartCommand: either a start came and the run goes again, or the run ends here and the
                // service waits for an unmetered network or stops, with no start in between (a later one finds no run and starts one).
                val rerun = withContext(Dispatchers.Main) {
                    if (again) return@withContext true
                    running = false
                    val settings = container.settings
                    if (UnmeteredWait.needed(remaining, settings.uploadOverWifiOnly, settings.uploadsPaused, connectivity?.isActiveNetworkMetered != false)) {
                        nm.notify(UploadNotifications.PROGRESS_ID, UploadNotifications.waitingForWifi(this@UploadForegroundService))
                        waitForUnmetered()
                    } else {
                        stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(lastStartId)
                    }
                    false
                }
            } while (rerun && isActive)
        }
    }

    /** Main thread. Registering reports the current default network at once, so Wi‑Fi that came back meanwhile resumes now. */
    private fun waitForUnmetered() {
        unmetered.arm()
        if (networkCallback != null) return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) =
                unmetered.onDefaultNetwork(caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED))
        }
        val registered = runCatching { connectivity?.registerDefaultNetworkCallback(callback) }.isSuccess && connectivity != null
        if (registered) {
            networkCallback = callback
        } else {
            // No callback to be had: as before, the queue resumes at the next start (app open, a send, boot).
            unmetered.disarm()
            stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(lastStartId)
        }
    }

    /** Main thread. */
    private fun stopWaiting() {
        unmetered.disarm()
        networkCallback?.let { cb -> runCatching { connectivity?.unregisterNetworkCallback(cb) } }
        networkCallback = null
    }

    /** Main thread: the default network is unmetered again. */
    private fun resumeFromWait() {
        stopWaiting()
        if (running) again = true else launchRun()
    }

    override fun onDestroy() {
        stopWaiting()
        main.removeCallbacksAndMessages(null)
        scope.cancel()
        super.onDestroy()
    }
}
