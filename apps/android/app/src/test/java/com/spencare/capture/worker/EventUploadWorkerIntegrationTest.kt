package com.spencare.capture.worker

import android.content.Context
import androidx.work.ListenableWorker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.spencare.capture.api.CaptureApiClient
import com.spencare.capture.api.HttpException
import com.spencare.capture.auth.AuthManager
import com.spencare.capture.model.CaptureEventResponse
import com.spencare.capture.outbox.CaptureOutbox
import io.mockk.coEvery
import io.mockk.every
import io.mockk.just
import io.mockk.mockk
import io.mockk.mockkConstructor
import io.mockk.runs
import io.mockk.unmockkConstructor
import io.mockk.verify
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Integration tests for EventUploadWorker.doWork().
 *
 * Uses mockkConstructor to inject fake AuthManager and CaptureApiClient
 * instances without a WorkerFactory or Robolectric. WorkerParameters is
 * mocked directly; doWork() is called as a suspend function.
 *
 * Covers: ownership check (matching/missing/mismatched userId, missing session),
 * success, duplicate, terminal error (400), retryable error (429), outbox lifecycle,
 * and retry-cap exhaustion.
 */
class EventUploadWorkerIntegrationTest {

    private val mockContext = mockk<Context>(relaxed = true) {
        every { applicationContext } returns this@mockk
    }

    // Default userId "user-test" is non-null so that the fail-closed ownership check
    // passes in all happy-path tests. Pass userId = null explicitly to test the
    // "no expected userId" rejection case.
    private fun makeWorker(
        sourceRefId: String? = "ref-001",
        userId: String? = "user-test",
        runAttemptCount: Int = 0,
    ): EventUploadWorker {
        val pairs = mutableListOf(
            EventUploadWorker.KEY_SOURCE_REF_ID to sourceRefId,
            EventUploadWorker.KEY_PACKAGE_NAME to "com.test",
            EventUploadWorker.KEY_TITLE to "Alert",
            EventUploadWorker.KEY_BODY to "500 debited",
            EventUploadWorker.KEY_DEVICE_RECEIVED_AT to "2026-10-26T10:00:00Z",
            EventUploadWorker.KEY_DEVICE_FINGERPRINT to "fp-001",
            EventUploadWorker.KEY_DEVICE_NAME to "Test Device",
        )
        if (userId != null) pairs.add(EventUploadWorker.KEY_USER_ID to userId)
        val data = workDataOf(*pairs.toTypedArray())
        val params = mockk<WorkerParameters>(relaxed = true) {
            every { inputData } returns data
            every { this@mockk.runAttemptCount } returns runAttemptCount
        }
        return EventUploadWorker(mockContext, params)
    }

    // stubClient also mocks getCurrentUserId() to return the same userId that makeWorker
    // uses by default. This is required because the fail-closed ownership check calls
    // getCurrentUserId() before postCaptureEvent, and an unstubbed MockK suspend function
    // returns null — which would short-circuit all happy-path tests with Result.retry().
    private fun stubClient(clientResult: kotlin.Result<CaptureEventResponse>) {
        mockkConstructor(AuthManager::class)
        coEvery { anyConstructed<AuthManager>().getCurrentUserId() } returns "user-test"
        coEvery { anyConstructed<AuthManager>().getRefreshedToken() } returns "fake-token"
        mockkConstructor(CaptureApiClient::class)
        coEvery { anyConstructed<CaptureApiClient>().postCaptureEvent(any()) } returns clientResult
    }

    @After
    fun tearDown() {
        unmockkConstructor(AuthManager::class, CaptureApiClient::class, CaptureOutbox::class)
    }

    private fun stubOutbox() {
        mockkConstructor(CaptureOutbox::class)
        every { anyConstructed<CaptureOutbox>().markDone(any()) } just runs
    }

    @Test
    fun `successful upload returns Result success`() = runTest {
        stubClient(
            kotlin.Result.success(
                CaptureEventResponse(
                    ok = true, eventId = "evt-001", status = "accepted",
                    duplicate = false, ignored = false, error = null,
                )
            )
        )
        assertEquals(ListenableWorker.Result.success(), makeWorker().doWork())
    }

    @Test
    fun `duplicate response returns Result success`() = runTest {
        stubClient(
            kotlin.Result.success(
                CaptureEventResponse(
                    ok = true, eventId = "evt-dup", status = null,
                    duplicate = true, ignored = false, error = null,
                )
            )
        )
        assertEquals(ListenableWorker.Result.success(), makeWorker().doWork())
    }

    @Test
    fun `HTTP 400 terminal error returns Result failure at attempt 0`() = runTest {
        stubClient(kotlin.Result.failure(HttpException(400, """{"error":"bad request"}""")))
        assertEquals(ListenableWorker.Result.failure(), makeWorker().doWork())
    }

    @Test
    fun `HTTP 429 retryable error returns Result retry at attempt 0`() = runTest {
        stubClient(kotlin.Result.failure(HttpException(429, """{"error":"rate limited"}""")))
        assertEquals(ListenableWorker.Result.retry(), makeWorker().doWork())
    }

    @Test
    fun `missing auth token returns Result retry at attempt 0`() = runTest {
        stubClient(kotlin.Result.failure(IllegalStateException("Not authenticated.")))
        assertEquals(ListenableWorker.Result.retry(), makeWorker().doWork())
    }

    @Test
    fun `recovery response (ok=true recovered=true) returns Result success`() = runTest {
        stubClient(
            kotlin.Result.success(
                CaptureEventResponse(
                    ok = true, eventId = "evt-recovery", status = "recovered",
                    duplicate = false, ignored = false, recovered = true, error = null,
                )
            )
        )
        assertEquals(ListenableWorker.Result.success(), makeWorker().doWork())
    }

    // ── Outbox lifecycle tests (scenarios 4, 6, 7) ───────────────────────────

    @Test
    fun `successful upload calls markDone on outbox`() = runTest {
        stubClient(
            kotlin.Result.success(
                CaptureEventResponse(
                    ok = true, eventId = "evt-001", status = "accepted",
                    duplicate = false, ignored = false, error = null,
                )
            )
        )
        stubOutbox()
        makeWorker().doWork()
        verify { anyConstructed<CaptureOutbox>().markDone("ref-001") }
    }

    @Test
    fun `terminal HTTP 400 failure calls markDone on outbox`() = runTest {
        stubClient(kotlin.Result.failure(HttpException(400, """{"error":"bad"}""")))
        stubOutbox()
        makeWorker().doWork()
        verify { anyConstructed<CaptureOutbox>().markDone("ref-001") }
    }

    @Test
    fun `retryable HTTP 429 does not call markDone on outbox`() = runTest {
        stubClient(kotlin.Result.failure(HttpException(429, """{"error":"rate limited"}""")))
        stubOutbox()
        makeWorker().doWork()
        verify(exactly = 0) { anyConstructed<CaptureOutbox>().markDone(any()) }
    }

    // ── Ownership check regression tests ─────────────────────────────────────
    //
    // The worker uses a fail-closed guard: an event is uploaded only when
    // KEY_USER_ID is present in the job data AND matches getCurrentUserId().
    // Four cases are tested explicitly.

    // Case 1: matching userId — upload is permitted.
    @Test
    fun `matching userId permits upload`() = runTest {
        stubClient(
            kotlin.Result.success(
                CaptureEventResponse(
                    ok = true, eventId = "evt-match", status = "accepted",
                    duplicate = false, ignored = false, error = null,
                )
            )
        )
        // makeWorker default userId = "user-test"; stubClient mocks getCurrentUserId = "user-test"
        val result = makeWorker(sourceRefId = "ref-match").doWork()
        assertEquals(ListenableWorker.Result.success(), result)
    }

    // Case 2: different userId — upload is prevented; event is dropped permanently.
    @Test
    fun `different userId drops event without uploading`() = runTest {
        mockkConstructor(AuthManager::class)
        coEvery { anyConstructed<AuthManager>().getCurrentUserId() } returns "user-b"
        stubOutbox()

        val result = makeWorker(sourceRefId = "ref-stale", userId = "user-a").doWork()

        assertEquals(ListenableWorker.Result.failure(), result)
        verify { anyConstructed<CaptureOutbox>().markDone("ref-stale") }
        // CaptureApiClient is never constructed — no upload
    }

    // Case 3: missing expected userId (old app version, no KEY_USER_ID in job data).
    // Ownership cannot be verified — drop permanently without uploading.
    @Test
    fun `missing expected userId drops event without uploading`() = runTest {
        mockkConstructor(AuthManager::class)
        stubOutbox()

        // userId = null means KEY_USER_ID is absent from WorkManager input data
        val result = makeWorker(sourceRefId = "ref-nouid", userId = null).doWork()

        assertEquals(ListenableWorker.Result.failure(), result)
        verify { anyConstructed<CaptureOutbox>().markDone("ref-nouid") }
        // CaptureApiClient is never constructed — no upload
    }

    // Case 4a: missing authenticated session on early attempts — retry, do not upload.
    @Test
    fun `missing authenticated session retries on early attempts`() = runTest {
        mockkConstructor(AuthManager::class)
        coEvery { anyConstructed<AuthManager>().getCurrentUserId() } returns null
        stubOutbox()

        val result = makeWorker(sourceRefId = "ref-nosession", userId = "user-x", runAttemptCount = 0).doWork()

        assertEquals(ListenableWorker.Result.retry(), result)
        // markDone must NOT be called — entry must survive for when session restores
        verify(exactly = 0) { anyConstructed<CaptureOutbox>().markDone(any()) }
    }

    // Case 4b: missing authenticated session after retry cap — drop permanently.
    @Test
    fun `missing authenticated session drops event after retry cap`() = runTest {
        mockkConstructor(AuthManager::class)
        coEvery { anyConstructed<AuthManager>().getCurrentUserId() } returns null
        stubOutbox()

        val result = makeWorker(sourceRefId = "ref-nosession", userId = "user-x", runAttemptCount = 3).doWork()

        assertEquals(ListenableWorker.Result.failure(), result)
        verify { anyConstructed<CaptureOutbox>().markDone("ref-nosession") }
    }

    // Phase 3 review: 401 after retry cap is exhausted must call markDone
    // to prevent the event from looping forever on every service restart.
    @Test
    fun `exhausted 401 retries calls markDone on outbox`() = runTest {
        stubClient(kotlin.Result.failure(HttpException(401, """{"error":"unauthorized"}""")))
        stubOutbox()
        val result = makeWorker(runAttemptCount = 3).doWork()
        assertEquals(ListenableWorker.Result.failure(), result)
        verify { anyConstructed<CaptureOutbox>().markDone("ref-001") }
    }
}
