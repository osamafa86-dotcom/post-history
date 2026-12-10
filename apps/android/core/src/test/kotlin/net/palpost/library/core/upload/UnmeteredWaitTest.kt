package net.palpost.library.core.upload

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UnmeteredWaitTest {
    @Test fun `the host waits only when Wi-Fi only stopped it on a metered network with work left`() {
        assertTrue(UnmeteredWait.needed(remaining = true, wifiOnly = true, paused = false, activeMetered = true))
        assertFalse("nothing left", UnmeteredWait.needed(remaining = false, wifiOnly = true, paused = false, activeMetered = true))
        assertFalse("any network will do", UnmeteredWait.needed(remaining = true, wifiOnly = false, paused = false, activeMetered = true))
        assertFalse("the reporter resumes a pause", UnmeteredWait.needed(remaining = true, wifiOnly = true, paused = true, activeMetered = true))
        assertFalse("on Wi-Fi already: a late receipt is no reason to wait", UnmeteredWait.needed(remaining = true, wifiOnly = true, paused = false, activeMetered = false))
    }

    @Test fun `Wi-Fi coming back resumes the queue once, and a metered network keeps it waiting`() {
        var resumes = 0
        val wait = UnmeteredWait { resumes++ }
        wait.arm()
        wait.onDefaultNetwork(unmetered = false) // still on mobile data
        assertEquals(0, resumes)
        assertTrue(wait.isArmed)
        wait.onDefaultNetwork(unmetered = true) // back on Wi-Fi
        assertEquals(1, resumes)
        assertFalse(wait.isArmed)
        wait.onDefaultNetwork(unmetered = true) // the same network's capabilities again
        assertEquals(1, resumes)
    }

    @Test fun `nothing resumes once the wait is called off, or before it began`() {
        var resumes = 0
        val wait = UnmeteredWait { resumes++ }
        wait.onDefaultNetwork(unmetered = true)
        wait.arm(); wait.disarm()
        wait.onDefaultNetwork(unmetered = true)
        assertEquals(0, resumes)
    }

    @Test fun `a second wait after a resume resumes again`() {
        var resumes = 0
        val wait = UnmeteredWait { resumes++ }
        wait.arm(); wait.onDefaultNetwork(unmetered = true)
        wait.arm(); wait.onDefaultNetwork(unmetered = false); wait.onDefaultNetwork(unmetered = true)
        assertEquals(2, resumes)
    }
}
