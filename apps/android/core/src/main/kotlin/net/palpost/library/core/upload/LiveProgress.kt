package net.palpost.library.core.upload

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlin.math.ceil

/**
 * What left the phone in the request on the wire, for display only (ADR 0010, amendment of 2026-12-10): above the offset the server
 * confirmed, never down within a transfer, at most four times a second and in steps of at least 0.5% of the file, so neither the
 * screen nor the notification is flooded. The file's last byte is always shown. Never stored: resuming starts from the server's
 * offset (`HEAD`) alone, as before.
 */
class LiveSendThrottle(confirmed: Long) {
    /** The highest offset written so far; never below the confirmed offset the transfer started from. */
    var sent: Long = confirmed
        private set

    /** The last offset handed on for display. */
    var shown: Long = confirmed
        private set

    private var shownAtMs: Long? = null

    /** Records an offset written to the connection and returns it when it is due on screen, else null. A lower one changes nothing. */
    fun record(offset: Long, sizeBytes: Long, nowMs: Long): Long? {
        if (offset <= sent) return null
        sent = offset
        if (offset < sizeBytes) {
            val last = shownAtMs
            if (last != null && nowMs - last < MIN_INTERVAL_MS) return null
            val step = maxOf(1L, ceil(sizeBytes * MIN_STEP_FRACTION).toLong())
            if (sent - shown < step) return null
        }
        shown = sent
        shownAtMs = nowMs
        return sent
    }

    companion object {
        const val MIN_INTERVAL_MS = 250L
        const val MIN_STEP_FRACTION = 0.005
    }
}

/**
 * The offset each row shows while its run sends, for the screens alone: in memory, set by the run and cleared when it ends. Never
 * read for resuming, never stored; a row that has no entry shows what the server confirmed.
 */
class LiveUploadOffsets {
    private val current = MutableStateFlow<Map<String, Long>>(emptyMap())
    val offsets: StateFlow<Map<String, Long>> = current

    fun show(taskId: String, offset: Long) = current.update { it + (taskId to offset) }

    fun clear(taskId: String) = current.update { it - taskId }
}
