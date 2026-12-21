package com.sparkharness.android.workbench

import com.sparkharness.android.team.Interest
import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.SparkException
import com.sparkharness.android.team.Updates
import com.sparkharness.android.team.Workbench
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest

/** One cancellable, read-only wait, independent of the UI's single-flight
 * operation slot. Changing focus never resets the last consumed waterline. */
internal class EventStream(
    private val api: Workbench,
    initial: Interest,
    private val active: () -> Boolean,
    private val receive: (Updates) -> Unit,
) {
    private val requested = MutableStateFlow(initial)
    private lateinit var cursor: String

    fun follow(interest: Interest) {
        requested.value = interest
    }

    suspend fun open(): Boolean {
        try {
            cursor = api.watch(null, requested.value).cursor
            return true
        } catch (error: SparkException) {
            // A pre-watch desktop rejects an unknown read-only action at its schema.
            if (error.problem == Problem.INVALID_INPUT || error.problem == Problem.UNSUPPORTED) return false
            throw error
        }
    }

    suspend fun collect() = requested.collectLatest { interest ->
        while (active()) {
            val update = try {
                api.watch(cursor, interest)
            } catch (error: SparkException) {
                if (error.problem != Problem.BUSY) throw error
                delay(1_000)
                continue
            }
            currentCoroutineContext().ensureActive()
            if (requested.value != interest || !active()) return@collectLatest
            cursor = update.cursor
            receive(update)
            // Even on bursts, leave room for ordinary requests. A full
            // desktop wait pool asks excess subscribers to back off.
            delay(if (update.deferred) 2_000 else 150)
        }
    }
}
