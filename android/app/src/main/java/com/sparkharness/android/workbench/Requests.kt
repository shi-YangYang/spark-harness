package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.SparkException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

internal enum class Work { OPEN, SEARCH, MORE, POLL, WRITE, READ_RECEIPT }

/** Main-thread, single-flight requests for one live link. Navigation supersedes reads;
 * writes take the slot synchronously, before waiting for cancellation of a poll. */
internal class Requests(private val scope: CoroutineScope, private val failure: (SparkException) -> Unit) {
    private val singleFlight = Mutex()
    private var job: Job? = null
    var work by mutableStateOf<Work?>(null)
        private set
    val locked get() = work == Work.WRITE

    fun start(next: Work, request: suspend () -> Unit): Boolean {
        if (locked || work != null && next in setOf(Work.POLL, Work.READ_RECEIPT)) return false
        job?.cancel()
        val task = scope.launch(start = CoroutineStart.LAZY) {
            try {
                // A second cancellation must not let a newer write overtake the
                // cleanup of an earlier read. The lock covers the entire request.
                singleFlight.withLock {
                    ensureActive()
                    request()
                }
            } catch (error: SparkException) {
                ensureActive()
                failure(error)
            } finally {
                if (job === coroutineContext[Job]) {
                    work = null
                    job = null
                }
            }
        }
        work = next
        job = task
        task.start()
        return true
    }
}
