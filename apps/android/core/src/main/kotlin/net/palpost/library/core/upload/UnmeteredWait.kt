package net.palpost.library.core.upload

/**
 * Android 10–13 under «Wi‑Fi only» (ADR 0061, amendment of 2026-12-10): a run that stopped because the phone's network is metered
 * (or gone) leaves the foreground service waiting, not ended, and the first unmetered default network resumes the queue by itself.
 * Android 14+ needs none of this: the job's `NETWORK_TYPE_UNMETERED` constraint brings it back.
 *
 * The network is the default one, the same the run asks about (`isActiveNetworkMetered`): an unmetered network that is not the
 * default would resume a run that stops again at once.
 */
class UnmeteredWait(private val resume: () -> Unit) {
    private var armed = false

    /** Waiting for an unmetered network now. Called on the host's thread; [onDefaultNetwork] on the system's. */
    @Synchronized fun arm() { armed = true }

    /** The host ends, or a start resumes the queue before the network does: no resume follows from here. */
    @Synchronized fun disarm() { armed = false }

    val isArmed: Boolean @Synchronized get() = armed

    /** The default network is now [unmetered] (or not, or gone): an unmetered one resumes the queue once; anything else waits on. */
    fun onDefaultNetwork(unmetered: Boolean) {
        if (!unmetered) return
        synchronized(this) { if (!armed) return; armed = false }
        resume()
    }

    companion object {
        /**
         * After a run: does the host wait for an unmetered network rather than end? Only when work is left, «Wi‑Fi only» is on, the
         * queue is not paused (the reporter resumes that), and the default network is metered or gone, which is what stopped it.
         * Work left on an unmetered network (a receipt not issued yet, a server that did not answer) ends the host as before.
         */
        fun needed(remaining: Boolean, wifiOnly: Boolean, paused: Boolean, activeMetered: Boolean): Boolean =
            remaining && wifiOnly && !paused && activeMetered
    }
}
