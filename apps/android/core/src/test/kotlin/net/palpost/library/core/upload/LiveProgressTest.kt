package net.palpost.library.core.upload

import kotlinx.coroutines.runBlocking
import net.palpost.library.api.apis.UploadsApi
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.io.FileInputStream
import java.io.FilterInputStream

/**
 * The live percentage (ADR 0010, amendment of 2026-12-10): what left the phone is shown above the confirmed offset, at most four
 * times a second and in steps of at least 0.5% of the file, never down within a transfer, back to the confirmed offset at once when
 * a request is cut, and never stored: resuming is from HEAD alone.
 */
class LiveProgressTest {
    private val server = MockWebServer()
    private lateinit var fake: FakeTusd
    private var now = 1_700_000_000_000L
    private val store = InMemoryUploadStore()
    private lateinit var file: File
    private val fileSize = 300 * 1024L + 17
    private val request = 64 * 1024L
    /** Every offset the server acknowledged or reported by HEAD. */
    private val acknowledged = java.util.Collections.synchronizedList(ArrayList<Long>())
    private val transport = TusTransport(
        observer = object : TusTransport.Observer {
            override fun onHead(offset: Long) { acknowledged.add(offset) }
            override fun onRequestDone(fromOffset: Long, toOffset: Long) { acknowledged.add(toOffset) }
        },
    )
    private val config = UploadEngine.Config(maxRequestPayloadBytes = 64 * 1024, minRequestPayloadBytes = 16 * 1024, chunkBytes = 8 * 1024, receiptPollBudgetMs = 60_000)

    /** Every read of the picked file takes 100 ms on the engine's clock, as a steady link would. */
    private val files = FileSource { uri ->
        object : FilterInputStream(FileInputStream(File(uri))) {
            override fun read(b: ByteArray, off: Int, len: Int): Int { now += 100; return super.read(b, off, len) }
        }
    }

    @Before fun start() {
        server.start()
        fake = FakeTusd({ server.url("").toString().trimEnd('/') }, { now })
        server.dispatcher = fake
        file = File.createTempFile("synthetic", ".bin").apply { deleteOnExit(); writeBytes(ByteArray(fileSize.toInt()) { (it % 251).toByte() }) }
        store.insert(
            UploadTask(
                id = "t1", materialId = "7b4a1f6e-3c2d-4e8f-9a1b-2c3d4e5f6a7b", kind = "original", fileUri = file.absolutePath, filename = "clip.mov",
                mimeType = "video/quicktime", sizeBytes = fileSize, idempotencyKey = "idem-1", createdAtEpochMs = now,
            ),
        )
        fake.sessionState = "verified"; fake.receipt = "R-202612-000001"
    }

    @After fun stop() = server.shutdown()

    /** What the run hands on for display, with the engine's clock when it did; and every confirmed offset the row was written with. */
    private class Seen {
        val shown = ArrayList<Pair<Long, Long>>()
        val stored = ArrayList<Long>()
        val values: List<Long> get() = shown.map { it.second }
    }

    private suspend fun run(seen: Seen): RunOutcome {
        val watching = object : UploadStore by store {
            override suspend fun update(task: UploadTask): Boolean { seen.stored.add(task.bytesConfirmed); return store.update(task) }
        }
        val engine = UploadEngine(watching, files, UploadsApi(server.url("/v1").toString().trimEnd('/')), transport, { now }, { ms -> now += ms }, config)
        return engine.run("t1") { _, shown -> seen.shown.add(now to shown) }
    }

    @Test fun `what left the phone is shown between confirmations, at most four times a second, and never stored`() = runBlocking {
        val seen = Seen()
        assertEquals(RunOutcome.Finished, run(seen))
        assertEquals(UploadState.VERIFIED, store.get("t1")!!.state)

        val values = seen.values
        assertTrue("shown during the transfer: $values", values.size >= 5)
        assertEquals("never down without a cut", values.sorted(), values)
        assertEquals("the last byte is shown", fileSize, values.last())
        assertTrue("shown between the server's acknowledgements: $values", values.any { it !in acknowledged && it != fileSize })
        // Four a second at most, in steps of at least 0.5% of the file; only the last byte may come sooner.
        val step = Math.ceil(fileSize * LiveSendThrottle.MIN_STEP_FRACTION).toLong()
        for (i in 1 until seen.shown.size) {
            if (seen.shown[i].second == fileSize) continue
            assertTrue("${seen.shown}", seen.shown[i].first - seen.shown[i - 1].first >= LiveSendThrottle.MIN_INTERVAL_MS)
            assertTrue("${seen.shown}", seen.shown[i].second - seen.shown[i - 1].second >= step)
        }
        // The row holds what the server acknowledged alone, never a live offset.
        assertTrue("stored: ${seen.stored}, acknowledged: $acknowledged", seen.stored.all { it == 0L || it in acknowledged })
    }

    @Test fun `a cut request falls back to the confirmed offset at once, and the resume starts from HEAD`() = runBlocking {
        fake.cutAtPatch.add(2)
        val seen = Seen()
        assertEquals(RunOutcome.Finished, run(seen))
        assertEquals(UploadState.VERIFIED, store.get("t1")!!.state)

        val values = seen.values
        val back = (1 until values.size).firstOrNull { values[it] < values[it - 1] }
        assertNotNull("the cut request's bytes stop being shown: $values", back)
        assertEquals("falls back to what the server acknowledged: $values", request, values[back!!])
        // The server kept half of the cut request; the transfer goes on from what HEAD reported.
        val resumed = request + request / 2
        assertTrue("HEAD: $acknowledged", resumed in acknowledged)
        assertTrue("then on from HEAD: $values", values.drop(back + 1).all { it > resumed })
        assertEquals(fileSize, values.last())
        assertTrue("stored: ${seen.stored}, acknowledged: $acknowledged", seen.stored.all { it == 0L || it in acknowledged })
    }

    @Test fun `the throttle shows at most four updates in a second of reports, never down`() {
        val throttle = LiveSendThrottle(confirmed = 0)
        val shown = ArrayList<Long>()
        // A hundred reports in one second, 1% of the file each: far faster than the cap.
        for (i in 1..100) throttle.record(i * 10L, sizeBytes = 2_000, nowMs = (i - 1) * 10L)?.let { shown.add(it) }
        assertEquals(4, shown.size)
        assertEquals(shown.sorted(), shown)
        assertEquals("the highest offset written is kept even when it is not shown", 1_000L, throttle.sent)
        assertNull("a lower report changes nothing", throttle.record(500, sizeBytes = 2_000, nowMs = 5_000))
        assertEquals(1_010L, throttle.record(1_010, sizeBytes = 2_000, nowMs = 6_000))
        assertNull("below half a percent of the file", throttle.record(1_015, sizeBytes = 2_000, nowMs = 7_000))
        assertEquals(1_020L, throttle.record(1_020, sizeBytes = 2_000, nowMs = 8_000))
        assertEquals("the file's last byte is shown at once", 2_000L, throttle.record(2_000, sizeBytes = 2_000, nowMs = 8_001))
    }
}
