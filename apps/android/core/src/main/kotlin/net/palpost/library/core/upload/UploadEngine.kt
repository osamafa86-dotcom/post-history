package net.palpost.library.core.upload

import io.tus.java.client.ProtocolException
import kotlinx.coroutines.delay
import net.palpost.library.api.apis.UploadsApi
import net.palpost.library.api.infrastructure.ClientException
import net.palpost.library.api.infrastructure.ServerException
import net.palpost.library.api.models.ClientFingerprint
import net.palpost.library.api.models.UploadSession
import net.palpost.library.api.models.UploadSessionCreate
import net.palpost.library.api.models.UploadSessionCreated
import net.palpost.library.core.net.ApiFailure
import java.io.FileNotFoundException
import java.io.IOException
import java.util.UUID

/** What a run of the engine ended with. */
sealed interface RunOutcome {
    /** The task reached a terminal state (verified, deduplicated or failed). */
    data object Finished : RunOutcome
    /** Stopped on request; progress is persisted and a later run resumes. */
    data object Stopped : RunOutcome
    /** Could not progress now (offline, server down, receipt not issued yet); call again later. */
    data class Pending(val retryAfterMs: Long) : RunOutcome
    /**
     * The next step is an authenticated request and the row's owner is not signed in (ADR 0093): nothing failed and no attempt
     * was spent; the row resumes from here when its owner signs in. The tus transfer, which carries the row's own upload token,
     * does not wait for this.
     */
    data object AwaitingOwner : RunOutcome
}

/**
 * Drives one [UploadTask] through its states, persisting after every step the server acknowledged, so
 * that a kill at any point resumes from the last confirmed byte: hashing → `POST /uploads` (idempotent)
 * → tus create → tus resume/patch → poll `GET /uploads/{id}` for the receipt number.
 *
 * Transient trouble (I/O, 5xx, 409 offset races) is retried with backoff for as long as the host lets the
 * run live; auth is handled by the HTTP client; everything else is a terminal [UploadFailure].
 */
class UploadEngine(
    private val store: UploadStore,
    private val files: FileSource,
    private val uploadsApi: UploadsApi,
    private val transport: TusTransport = TusTransport(),
    private val clock: () -> Long = System::currentTimeMillis,
    private val sleep: suspend (Long) -> Unit = { delay(it) },
    private val config: Config = Config(),
    /** Battery permitting: the full SHA-256 costs one read of the file before any byte is sent. */
    private val allowFullHash: () -> Boolean = { true },
    /** Gate tokens for sessions whose endpoint is behind the ingest gate (SEC-07); null where there is no attester. */
    private val ingestTokens: IngestTokens? = null,
    /**
     * May an authenticated request go for this row now (`AccountScope.owns(task.ownerAccount)`, ADR 0093)? Read before every
     * session creation, gate token and receipt poll, so a sign-out mid-run is honoured at the next one.
     */
    private val mayAct: (UploadTask) -> Boolean = { true },
    /**
     * Has the reporter cancelled this row (ADR 0112)? Read before every step and every chunk, and before every write: a cancelled
     * run stops where it is and writes nothing more, even before the row's deletion is seen.
     */
    private val isCancelled: (taskId: String) -> Boolean = { false },
    /** Ends on the server the session of a row found cancelled or gone mid-run (ADR 0112); null where nothing is aborted (netlab). */
    private val aborts: SessionAborts? = null,
) {
    /** Consecutive 401s from the gate per session; one fresh token is tried before the session counts as lost. */
    private val gateRejections = HashMap<String, Int>()

    /** Rows whose upload token this run renewed once (the server refused the creation with no upload behind it): a second refusal ends the row. */
    private val renewedTokens = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /** The row as each run last read or wrote it: what a cancelled row's session abort is sent from once the row is gone. */
    private val lastKnown = java.util.concurrent.ConcurrentHashMap<String, UploadTask>()

    data class Config(
        val maxRequestPayloadBytes: Int = 16 * 1024 * 1024,
        /**
         * Floor for a PATCH on a slow link; the ceiling is the session's part size. 256 KiB is the part the
         * netlab reference client uses on field-weak (ADR 0007, amendment of 2026-10-20): at ~43 kbit/s it
         * ends in ~50 s, inside a connected window and the read timeout.
         */
        val minRequestPayloadBytes: Int = 256 * 1024,
        /**
         * A PATCH is sized so that it ends within this on the link as observed ([RequestSizer]). 40 s leaves
         * room for one 20 s blackout before the 90 s read timeout and halves the per-request cost measured
         * with 20 s (connection, 100-continue, tail recovery on a 300 ms lossy link).
         */
        val requestTargetMs: Long = 40_000,
        val chunkBytes: Int = TusTransport.DEFAULT_CHUNK_BYTES,
        val backoffMs: List<Long> = listOf(2_000, 5_000, 15_000, 30_000, 60_000),
        /** How long one run keeps polling for the receipt before handing back [RunOutcome.Pending]. */
        val receiptPollBudgetMs: Long = 10 * 60_000,
        val receiptPollMs: List<Long> = listOf(3_000, 5_000, 10_000, 20_000, 30_000),
        val transientLimit: Int = Int.MAX_VALUE,
    )

    /**
     * The offset to show while a transfer runs (ADR 0010, amendment of 2026-12-10): what left the phone, ahead of what is confirmed
     * and persisted, at most four times a second and never down within a transfer ([LiveSendThrottle]); and the confirmed offset
     * again when a request fails or is cut, so the screen falls back to what the server holds. For display only: never stored.
     */
    fun interface ProgressListener { fun onProgress(task: UploadTask, bytesSent: Long) }

    suspend fun run(taskId: String, shouldStop: () -> Boolean = { false }, listener: ProgressListener? = null): RunOutcome {
        val stop = { shouldStop() || isCancelled(taskId) }
        return try {
            val outcome = steps(taskId, stop, listener)
            if (isCancelled(taskId)) gone(taskId) else outcome
        } catch (e: Gone) {
            gone(taskId)
        } finally {
            lastKnown.remove(taskId)
            renewedTokens.remove(taskId)
        }
    }

    /**
     * The host's last line for a run that threw what no step expects (a provider's runtime error, a bug): the row fails with
     * [UploadFailure.UNKNOWN], which the reporter can retry, instead of the exception taking the process down, and with it every
     * later launch that resumes the queue.
     */
    suspend fun failUnexpected(taskId: String) {
        val task = store.get(taskId) ?: return
        if (task.state.terminal || isCancelled(taskId)) return
        store.update(task.copy(state = UploadState.FAILED, failure = UploadFailure.UNKNOWN, failureCode = null, updatedAtEpochMs = clock()))
    }

    /** The row was cancelled or deleted under the run: nothing more is written, and its session, if it has one, is ended on the server. */
    private suspend fun gone(taskId: String): RunOutcome {
        lastKnown[taskId]?.let { aborts?.abort(it) }
        return RunOutcome.Finished
    }

    private suspend fun steps(taskId: String, shouldStop: () -> Boolean, listener: ProgressListener?): RunOutcome {
        var transientFailures = 0
        var sizer: RequestSizer? = null
        while (true) {
            val task = store.get(taskId) ?: throw Gone()
            lastKnown[taskId] = task
            if (task.state.terminal) return RunOutcome.Finished
            if (shouldStop()) return RunOutcome.Stopped
            try {
                when (task.state) {
                    UploadState.QUEUED, UploadState.HASHING -> hash(task, shouldStop)
                    UploadState.CREATING_SESSION -> if (mayAct(task)) createSession(task) else return RunOutcome.AwaitingOwner
                    UploadState.UPLOADING -> {
                        // A session behind the ingest gate needs a token in its owner's name for every new part.
                        if (task.ingestTokenRequired && !mayAct(task)) return RunOutcome.AwaitingOwner
                        val s = sizer ?: sizerFor(task).also { sizer = it }
                        val outcome = transfer(task, s, shouldStop, listener)
                        if (outcome != null) return outcome
                    }
                    UploadState.AWAITING_RECEIPT -> if (mayAct(task)) awaitReceipt(task, shouldStop)?.let { return it } else return RunOutcome.AwaitingOwner
                    else -> return RunOutcome.Finished
                }
                transientFailures = 0
            } catch (e: Transient) {
                // Bytes the server took during the failed step (acknowledged requests, or the offset HEAD found
                // after a cut) are progress: the link is alive, so the wait starts over from the shortest.
                val confirmedNow = store.get(taskId)?.bytesConfirmed ?: task.bytesConfirmed
                if (confirmedNow > task.bytesConfirmed) transientFailures = 0
                transientFailures++
                if (transientFailures > config.transientLimit) return RunOutcome.Pending(config.backoffMs.last())
                val wait = config.backoffMs[minOf(transientFailures - 1, config.backoffMs.lastIndex)]
                if (shouldStop()) return RunOutcome.Stopped
                sleep(wait)
            }
        }
    }

    /** Writes over the row; a row cancelled or gone is never written back (ADR 0112) and ends the run. */
    private suspend fun persist(task: UploadTask) {
        lastKnown[task.id] = task
        if (isCancelled(task.id) || !store.update(task.copy(updatedAtEpochMs = clock()))) throw Gone()
    }

    /** One sizer per run: the first request is the session's part size, later ones follow the link. */
    private fun sizerFor(task: UploadTask): RequestSizer {
        val ceiling = (task.partSizeBytes ?: config.maxRequestPayloadBytes.toLong()).coerceIn(config.minRequestPayloadBytes.toLong(), config.maxRequestPayloadBytes.toLong()).toInt()
        return RequestSizer(minBytes = minOf(config.minRequestPayloadBytes, ceiling), maxBytes = ceiling, targetMs = config.requestTargetMs, clock = clock)
    }

    private suspend fun fail(task: UploadTask, failure: UploadFailure, code: String? = null) =
        persist(task.copy(state = UploadState.FAILED, failure = failure, failureCode = code))

    private suspend fun hash(task: UploadTask, shouldStop: () -> Boolean) {
        persist(task.copy(state = UploadState.HASHING))
        val digests = try {
            Hashing.digests(files, task.fileUri, task.sizeBytes, full = allowFullHash(), isCancelled = shouldStop)
        } catch (e: Hashing.InterruptedHashException) {
            return // the run loop sees shouldStop() and returns Stopped; state stays HASHING
        } catch (e: FileNotFoundException) {
            fail(task, UploadFailure.FILE_UNAVAILABLE); return
        } catch (e: SecurityException) {
            fail(task, UploadFailure.FILE_UNAVAILABLE); return
        }
        persist(task.copy(state = UploadState.CREATING_SESSION, sha256 = digests.sha256, headSha256 = digests.headSha256, tailSha256 = digests.tailSha256))
    }

    private suspend fun createSession(task: UploadTask) {
        val session = try {
            uploadsApi.createUploadSession(task.idempotencyKey, sessionRequest(task))
        } catch (e: ClientException) {
            if (e.statusCode == 401 || e.statusCode == 429) throw Transient(e)
            fail(task, UploadFailure.REJECTED, ApiFailure.from(e)?.code ?: e.statusCode.toString()); return
        } catch (e: ServerException) {
            throw Transient(e)
        } catch (e: IOException) {
            throw Transient(e)
        }
        persist(withSession(task, session).copy(state = UploadState.UPLOADING, attempts = 0))
    }

    /** The body of `POST /uploads` for a row: the same on every call, so a repeat under the row's key is the same request. */
    private fun sessionRequest(task: UploadTask) = UploadSessionCreate(
        materialId = UUID.fromString(task.materialId),
        kind = UploadSessionCreate.Kind.entries.firstOrNull { it.value == task.kind } ?: UploadSessionCreate.Kind.original,
        sizeBytes = task.sizeBytes,
        filename = task.filename,
        mimeType = task.mimeType,
        clientSha256 = task.sha256,
        clientFingerprint = if (task.headSha256 != null && task.tailSha256 != null) ClientFingerprint(task.sizeBytes, task.headSha256, task.tailSha256) else null,
    )

    private fun withSession(task: UploadTask, session: UploadSessionCreated) = task.copy(
        sessionId = session.id.toString(),
        tusEndpoint = session.tusEndpoint.toString(),
        uploadToken = session.uploadToken,
        tokenExpiresAtEpochMs = session.uploadTokenExpiresAt.toInstant().toEpochMilli(),
        sessionExpiresAtEpochMs = session.expiresAt.toInstant().toEpochMilli(),
        partSizeBytes = session.partSizeBytes,
        ingestTokenRequired = session.ingestTokenRequired == true,
    )

    /**
     * The server refused the row's tus creation and no upload is behind it (HEAD answers 404): the upload token lapsed before the
     * upload existed, since pre-create alone asks for it. The server judges the lapse, not the phone's clock: a phone whose clock
     * runs ahead of the server's would see every token lapsed the moment it arrives (ADR 0010, amendments of 2026-12-10).
     *
     * The first time in a run, `POST /uploads` again under the row's own Idempotency-Key and body, in its owner's name: while the
     * session is still `created` the server answers with a fresh token for the same session, and the loop creates again with it (a
     * key the server no longer remembers gives a new session, as good for a row that has sent nothing). A fresh token refused too,
     * or a 409 (the session is past `created` with no upload behind it), ends the row: no renewal loop.
     */
    private suspend fun lapsedToken(task: UploadTask): RunOutcome? {
        if (task.id in renewedTokens) { fail(task, UploadFailure.SESSION_EXPIRED, "403"); return null }
        if (!mayAct(task)) return RunOutcome.AwaitingOwner
        val session = try {
            uploadsApi.createUploadSession(task.idempotencyKey, sessionRequest(task))
        } catch (e: ClientException) {
            if (e.statusCode == 401 || e.statusCode == 429) throw Transient(e)
            if (e.statusCode == 409) { fail(task, UploadFailure.SESSION_EXPIRED, ApiFailure.from(e)?.code ?: "409"); return null }
            fail(task, UploadFailure.REJECTED, ApiFailure.from(e)?.code ?: e.statusCode.toString()); return null
        } catch (e: ServerException) {
            throw Transient(e)
        } catch (e: IOException) {
            throw Transient(e)
        }
        // Marked once the fresh token is in hand: a renewal that did not get through is tried again after the backoff.
        renewedTokens += task.id
        persist(withSession(task, session))
        return null
    }

    /** Returns an outcome when the run must end here; null when the loop should continue with the next state. */
    private suspend fun transfer(task: UploadTask, sizer: RequestSizer, shouldStop: () -> Boolean, listener: ProgressListener?): RunOutcome? {
        val token = task.uploadToken ?: run { fail(task, UploadFailure.UNKNOWN); return null }

        var current = task
        val headers = gateHeaders(current)
        // The upload token opens the session's one tus creation and is checked there alone (pre-create): an upload that exists
        // resumes from HEAD whatever the token's age, and its lapse is never checked against the phone's clock.
        if (current.tusUploadUrl == null) {
            val url = try {
                transport.create(current.tusEndpoint!!, token, current.sizeBytes, mapOf("upload_session_id" to current.sessionId!!, "filename" to current.filename), headers)
            } catch (e: ProtocolException) {
                // The server allows one tus creation per session (pre-create reserves it, SEC-06). A 403 here after a lost 201 means
                // the upload already exists under its deterministic id (= session id): adopt it before anything else, since the
                // reporter's bytes may already be there. With no upload behind it, the token lapsed: renewed once.
                if (TusTransport.status(e) != 403) return classify(current, e)
                when (val found = recoverExistingUpload(current, token, headers)) {
                    is Existing.Found -> found.url
                    Existing.Absent -> return lapsedToken(current)
                    Existing.Refused -> return classify(current, e)
                }
            } catch (e: IngestTokenException) {
                return gateTokenFailed(current, e)
            } catch (e: IOException) {
                throw Transient(e)
            }
            current = current.copy(tusUploadUrl = url)
            persist(current)
        }

        val latest = current
        // What left the phone is shown live and never stored; resuming is from HEAD alone (ADR 0010, amendment of 2026-12-10).
        var live = LiveSendThrottle(latest.bytesConfirmed)
        var confirmedSoFar = latest.bytesConfirmed
        var ended = false
        val confirmed = try {
            transport.upload(
                uploadUrl = latest.tusUploadUrl!!,
                token = token,
                sizeBytes = latest.sizeBytes,
                openStream = { files.open(latest.fileUri) },
                requestPayloadBytes = { offset -> sizer.begin(offset) },
                chunkBytes = config.chunkBytes,
                shouldStop = shouldStop,
                // What HEAD reports is what the server holds, including the tail of a request that was cut:
                // confirmed progress, never a step back (a lower offset is resumed from, not displayed).
                onHead = { offset ->
                    sizer.serverOffset(offset)
                    confirmedSoFar = offset
                    live = LiveSendThrottle(offset)
                    if (offset > latest.bytesConfirmed) blockingPersist(latest.copy(bytesConfirmed = offset, attempts = 0))
                },
                onConfirmed = { offset ->
                    gateRejections.remove(latest.sessionId)
                    sizer.acknowledged(offset)
                    confirmedSoFar = offset
                    if (offset != latest.bytesConfirmed) blockingPersist(latest.copy(bytesConfirmed = offset, attempts = 0))
                },
                onSent = { sent -> live.record(sent, latest.sizeBytes, clock())?.let { listener?.onProgress(latest, it) } },
                headers = headers,
            ).also { ended = true }
        } catch (e: IngestTokenException) {
            sizer.failed()
            return gateTokenFailed(current, e)
        } catch (e: ProtocolException) {
            sizer.failed()
            return classify(current, e)
        } catch (e: FileNotFoundException) {
            fail(current, UploadFailure.FILE_UNAVAILABLE); return null
        } catch (e: SecurityException) {
            // The read grant on the picked file is gone (revoked, or the provider forgot it): the same as a file that is not there.
            fail(current, UploadFailure.FILE_UNAVAILABLE); return null
        } catch (e: IOException) {
            sizer.failed()
            persist((store.get(current.id) ?: current).copy(attempts = current.attempts + 1))
            throw Transient(e)
        } finally {
            // A request that failed or was cut: what left the phone and the server did not confirm is no longer shown, at once and
            // not after the next HEAD, which may be far off with no network.
            if (!ended && live.shown > confirmedSoFar) listener?.onProgress(latest, confirmedSoFar)
        }
        val fresh = store.get(current.id) ?: throw Gone()
        if (confirmed >= current.sizeBytes) {
            persist(fresh.copy(state = UploadState.AWAITING_RECEIPT, bytesConfirmed = current.sizeBytes))
            return null
        }
        return if (shouldStop()) RunOutcome.Stopped else throw Transient(IOException("upload ended early at $confirmed"))
    }

    /** What HEAD found on the URL the server gives a session's upload (ChangeFileInfo.ID = session id). */
    private sealed interface Existing {
        data class Found(val url: String) : Existing
        /** 404 or 410: no upload behind the session. */
        data object Absent : Existing
        /** Any other answer: the creation's refusal stands. */
        data object Refused : Existing
    }

    /** `HEAD <tus_endpoint><session_id>`. */
    private fun recoverExistingUpload(task: UploadTask, token: String, headers: () -> Map<String, String>): Existing {
        val url = task.tusEndpoint!!.trimEnd('/') + "/" + task.sessionId!!
        return try {
            transport.offset(url, token, headers); Existing.Found(url)
        } catch (e: ProtocolException) {
            when (TusTransport.status(e)) {
                null -> throw Transient(e)
                404, 410 -> Existing.Absent
                else -> Existing.Refused
            }
        } catch (e: IOException) {
            throw Transient(e)
        }
    }

    /** A persisted write from a non-suspending callback: the store is synchronous underneath on both platforms. */
    private fun blockingPersist(task: UploadTask) = kotlinx.coroutines.runBlocking { persist(task) }

    /** `Ingest-Token` on every tus request of a gated session, from the cache or fetched when it is about to lapse. */
    private fun gateHeaders(task: UploadTask): () -> Map<String, String> {
        if (!task.ingestTokenRequired) return TusTransport.NO_HEADERS
        val sessionId = task.sessionId!!
        return {
            val tokens = ingestTokens ?: throw IngestTokenException(UploadFailure.DEVICE_NOT_TRUSTED)
            mapOf(INGEST_TOKEN_HEADER to tokens.currentBlocking(sessionId))
        }
    }

    private suspend fun gateTokenFailed(task: UploadTask, e: IngestTokenException): RunOutcome? {
        val failure = e.failure ?: throw Transient(e)
        fail(task, failure); return null
    }

    private suspend fun classify(task: UploadTask, e: ProtocolException): RunOutcome? {
        val status = TusTransport.status(e)
        if (status == 401 && task.ingestTokenRequired) {
            // The gate answers 401 for a missing, damaged or lapsed token: a fresh one, then HEAD. A second 401 in a
            // row with a fresh token is the upload token itself (pre-create hook), which only a new session cures.
            val sessionId = task.sessionId!!
            val seen = (gateRejections[sessionId] ?: 0) + 1
            gateRejections[sessionId] = seen
            if (seen <= 1) { ingestTokens?.invalidate(sessionId); throw Transient(e) }
            gateRejections.remove(sessionId)
        }
        return when (status) {
            null -> throw Transient(e)
            401, 403 -> { fail(task, UploadFailure.SESSION_EXPIRED, status.toString()); null }
            404, 410 -> { fail(task, UploadFailure.SESSION_EXPIRED, status.toString()); null }
            409, 423 -> throw Transient(e) // offset race or lock held by a dying connection: HEAD again shortly
            in 500..599 -> throw Transient(e)
            else -> { fail(task, UploadFailure.REJECTED, status.toString()); null }
        }
    }

    private suspend fun awaitReceipt(task: UploadTask, shouldStop: () -> Boolean): RunOutcome? {
        val started = clock()
        var poll = 0
        while (true) {
            if (shouldStop()) return RunOutcome.Stopped
            if (!mayAct(task)) return RunOutcome.AwaitingOwner
            val session = try {
                uploadsApi.getUploadSession(UUID.fromString(task.sessionId!!))
            } catch (e: ClientException) {
                if (e.statusCode == 404) { fail(task, UploadFailure.UNKNOWN, "not_found"); return null }
                throw Transient(e)
            } catch (e: ServerException) {
                throw Transient(e)
            } catch (e: IOException) {
                throw Transient(e)
            }
            when (session.state) {
                UploadSession.State.verified -> { persist(task.copy(state = UploadState.VERIFIED, receiptNumber = session.receiptNumber)); return null }
                UploadSession.State.deduplicated -> { persist(task.copy(state = UploadState.DEDUPLICATED, receiptNumber = session.receiptNumber)); return null }
                UploadSession.State.failed -> {
                    val failure = when (session.failureReason) {
                        UploadSession.FailureReason.checksum_mismatch -> UploadFailure.CHECKSUM_MISMATCH
                        UploadSession.FailureReason.invalid_file -> UploadFailure.INVALID_FILE
                        UploadSession.FailureReason.expired -> UploadFailure.SESSION_EXPIRED
                        UploadSession.FailureReason.aborted -> UploadFailure.ABORTED
                        UploadSession.FailureReason.storage_error -> UploadFailure.STORAGE_ERROR
                        null -> UploadFailure.UNKNOWN
                    }
                    fail(task, failure, session.failureReason?.value); return null
                }
                else -> {
                    if (clock() - started >= config.receiptPollBudgetMs) return RunOutcome.Pending(config.receiptPollMs.last())
                    sleep(config.receiptPollMs[minOf(poll, config.receiptPollMs.lastIndex)])
                    poll++
                }
            }
        }
    }

    private class Transient(cause: Throwable) : Exception(cause)

    /** The row was cancelled or deleted mid-run. No subtype of what the steps catch, so it reaches [run] from inside the transport too. */
    private class Gone : Exception()

    companion object {
        const val INGEST_TOKEN_HEADER = "Ingest-Token"
    }
}
