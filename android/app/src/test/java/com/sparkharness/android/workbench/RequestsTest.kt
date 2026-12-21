package com.sparkharness.android.workbench

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RequestsTest {
    @Test fun rapidNavigationAndSubmitWaitForAnAbortedPollAndRejectDoubleTaps() = runTest {
        val timeline = mutableListOf<String>()
        val lane = Requests(this) { throw it }
        lane.start(Work.POLL) {
            try {
                awaitCancellation()
            } finally {
                withContext(NonCancellable) {
                    delay(120)
                    timeline += "poll closed"
                }
            }
        }
        runCurrent()
        lane.start(Work.OPEN) { timeline += "stale" }
        runCurrent()
        assertTrue(lane.start(Work.WRITE) { timeline += "send" })
        assertFalse(lane.start(Work.WRITE) { timeline += "double" })
        assertFalse(lane.start(Work.POLL) { timeline += "poll" })
        advanceUntilIdle()
        assertEquals(listOf("poll closed", "send"), timeline)
        assertNull(lane.work)
    }
}
