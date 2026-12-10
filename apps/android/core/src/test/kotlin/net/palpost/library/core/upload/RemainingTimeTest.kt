package net.palpost.library.core.upload

import net.palpost.library.core.send.UploadItem
import net.palpost.library.core.send.UploadOverview
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The time left under an upload row (ADR 0010, amendment (d) of 2026-12-10): a moving average over about 15 s of the live bytes,
 * nothing before about 5 s of sending, rounded to words, and gone when the file stops being sent.
 */
class RemainingTimeTest {
    @Test fun `nothing before five seconds of sending`() {
        val e = TransferRateEstimator()
        for (i in 0..4) e.record(i * 1_000L, atMs = i * 1_000L)
        assertNull("four seconds of samples are not enough", e.bytesPerSecond)
        assertNull(e.remaining(sizeBytes = 100_000, offset = 4_000))
        e.record(5_000, atMs = 5_000)
        assertEquals(1_000.0, e.bytesPerSecond!!, 1e-9)
        assertEquals(95.0, e.secondsRemaining(sizeBytes = 100_000, offset = 5_000)!!, 1e-9)
        assertEquals(RemainingTime.Minutes(2), e.remaining(sizeBytes = 100_000, offset = 5_000))
    }

    @Test fun `the rate is a moving average over the last fifteen seconds`() {
        val e = TransferRateEstimator()
        for (i in 0..20) e.record(i * 1_000L, atMs = i * 1_000L)
        assertEquals(1_000.0, e.bytesPerSecond!!, 1e-9)
        // One second at ten times the speed moves the estimate a little.
        e.record(30_000, atMs = 21_000)
        val smoothed = e.bytesPerSecond!!
        assertTrue("$smoothed", smoothed > 1_000 && smoothed < 2_000)
        // Then fifteen seconds at the new speed: the slow part has left the window.
        for (i in 22..37) e.record(30_000 + (i - 21) * 10_000L, atMs = i * 1_000L)
        assertEquals(10_000.0, e.bytesPerSecond!!, 1e-9)
    }

    @Test fun `sparse samples on a slow link still give a rate`() {
        val e = TransferRateEstimator()
        e.record(0, atMs = 0)
        e.record(5_000_000, atMs = 40_000)
        e.record(10_000_000, atMs = 80_000)
        assertEquals(125_000.0, e.bytesPerSecond!!, 1e-9)
    }

    @Test fun `a request that falls back, a stall or a reset shows nothing`() {
        val e = TransferRateEstimator()
        for (i in 0..6) e.record(i * 500L, atMs = i * 1_000L)
        assertNotNull(e.bytesPerSecond)
        e.record(400, atMs = 7_000)
        assertNull("a cut request falls back, and the estimate starts over", e.bytesPerSecond)

        val stalled = TransferRateEstimator()
        for (i in 0..7) stalled.record(700, atMs = i * 1_000L)
        assertNull("no progress, no time left", stalled.bytesPerSecond)

        val paused = TransferRateEstimator()
        for (i in 0..6) paused.record(i * 500L, atMs = i * 1_000L)
        paused.reset()
        paused.record(3_500, atMs = 20_000)
        assertNull("after a pause it waits for five more seconds", paused.bytesPerSecond)
    }

    @Test fun `the time left is said in words, never seconds`() {
        assertEquals(RemainingTime.UnderAMinute, RemainingTime.of(0.0))
        assertEquals(RemainingTime.UnderAMinute, RemainingTime.of(59.9))
        assertEquals(RemainingTime.Minutes(1), RemainingTime.of(60.0))
        assertEquals(RemainingTime.Minutes(1), RemainingTime.of(89.0))
        assertEquals(RemainingTime.Minutes(2), RemainingTime.of(90.0))
        assertEquals(RemainingTime.Minutes(3), RemainingTime.of(185.0))
        assertEquals(RemainingTime.Minutes(59), RemainingTime.of(59 * 60.0))
        assertEquals("never «about 60 minutes»", RemainingTime.Hours(1), RemainingTime.of(59.6 * 60))
        assertEquals(RemainingTime.Hours(1), RemainingTime.of(5_399.0))
        assertEquals(RemainingTime.Hours(2), RemainingTime.of(5_400.0))
        assertEquals(RemainingTime.Hours(3), RemainingTime.of(3 * 3_600.0 + 600))
    }

    @Test fun `a row shows the time left only while its file is being sent`() {
        val estimate = RemainingTime.Minutes(3)
        val sending = UploadItem("i", "m", 100, 40, UploadItem.State.TRANSFERRING)
        assertEquals(estimate, UploadOverview.remaining(sending, estimate, online = true))
        assertNull("not before enough data", UploadOverview.remaining(sending, null, online = true))
        assertNull("gone when the network is", UploadOverview.remaining(sending, estimate, online = false))
        assertNull("gone when paused", UploadOverview.remaining(sending.copy(paused = true), estimate, online = true))
        for (state in UploadItem.State.entries.filter { it != UploadItem.State.TRANSFERRING }) {
            assertNull("$state", UploadOverview.remaining(sending.copy(state = state), estimate, online = true))
        }
    }
}
