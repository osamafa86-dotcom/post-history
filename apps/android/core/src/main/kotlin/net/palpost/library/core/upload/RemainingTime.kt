package net.palpost.library.core.upload

import kotlin.math.roundToInt

/**
 * The upload rate smoothed for the time left (ADR 0010, amendment (d) of 2026-12-10): a moving average over the last 15 s of the offsets
 * shown (what left the phone, and what the server confirmed), with the last sample before the window kept as its start, so sparse
 * samples on a slow link still give a rate. Nothing before 5 s of sending or without progress; a lower offset (a request that failed
 * or was cut) starts over.
 */
class TransferRateEstimator(private val windowMs: Long = WINDOW_MS, private val minimumSpanMs: Long = MINIMUM_SPAN_MS) {
    private val samples = ArrayDeque<Pair<Long, Long>>() // at (ms) to offset

    fun record(offset: Long, atMs: Long) {
        samples.lastOrNull()?.let { if (offset < it.second) samples.clear() }
        samples.addLast(atMs to offset)
        // The samples inside the window stay, and the last one before it as its start.
        while (samples.size > 2 && atMs - samples[1].first >= windowMs) samples.removeFirst()
    }

    fun reset() = samples.clear()

    /** Bytes a second, or null before 5 s of samples or without progress. */
    val bytesPerSecond: Double?
        get() {
            val first = samples.firstOrNull() ?: return null
            val last = samples.last()
            val ms = last.first - first.first
            val bytes = last.second - first.second
            if (ms < minimumSpanMs || bytes <= 0) return null
            return bytes * 1000.0 / ms
        }

    fun secondsRemaining(sizeBytes: Long, offset: Long): Double? {
        val rate = bytesPerSecond ?: return null
        if (sizeBytes <= offset) return null
        return (sizeBytes - offset) / rate
    }

    /** The time left as it is said, or null before enough data. */
    fun remaining(sizeBytes: Long, offset: Long): RemainingTime? = secondsRemaining(sizeBytes, offset)?.let { RemainingTime.of(it) }

    companion object {
        const val WINDOW_MS = 15_000L
        const val MINIMUM_SPAN_MS = 5_000L
    }
}

/** The time left as the reporter is told it: «less than a minute», then minutes, then hours, to the nearest. Never seconds. */
sealed interface RemainingTime {
    data object UnderAMinute : RemainingTime
    data class Minutes(val count: Int) : RemainingTime
    data class Hours(val count: Int) : RemainingTime

    companion object {
        fun of(seconds: Double): RemainingTime {
            if (seconds < 60) return UnderAMinute
            val minutes = (seconds / 60).roundToInt()
            if (minutes < 60) return Minutes(maxOf(1, minutes))
            return Hours(maxOf(1, (seconds / 3600).roundToInt()))
        }
    }
}
