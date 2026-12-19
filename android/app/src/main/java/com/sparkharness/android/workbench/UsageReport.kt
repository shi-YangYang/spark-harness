package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.ModelUsage
import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.SparkException
import com.sparkharness.android.team.Usage
import com.sparkharness.android.team.UsageChannel
import com.sparkharness.android.team.legacyUsage

private const val WINDOW = 30

internal class UsageReport(private val desk: Desktop) {
    var report by mutableStateOf<Usage?>(null)
        private set
    private val seat get() = desk.seat
    private val pages = Pages<ModelUsage> { it.label }
    private var legacy: Usage? = null
    val position get() = pages.position
    val more get() = pages.hasMore
    val incomplete get() = !more && pages.rows.size != pages.total

    suspend fun load(append: Boolean) {
        val offset = if (append) pages.offset else 0
        val previous = report
        val next = read(seat.days, offset)
        if (append && previous != null && !previous.sameSummary(next)) {
            // The desktop recomputes each page. Treat a changed window as a missing
            // continuation: keep the last coherent rows and stop until a fresh read.
            pages.accept(emptyList(), previous.total, true)
            desk.error = "用量已变化，请刷新。"
            return
        }
        val rows = if (legacy == null) next.models
            else next.models.subList(offset, minOf(offset + WINDOW, next.total))
        pages.accept(rows, next.total, append)
        report = next.copy(models = pages.rows)
    }

    private suspend fun read(days: Int, offset: Int): Usage {
        if (offset > 0) legacy?.let { return it }
        return try {
            desk.api.usage(UsageChannel.OWNER, days, offset, WINDOW).also { legacy = null }
        } catch (error: SparkException) {
            // A relay HTTP 400 is not a desktop rejecting the new read-only query.
            if (offset != 0 || !error.rejectedByDesktop ||
                error.problem != Problem.INVALID_INPUT && error.problem != Problem.UNSUPPORTED) throw error
            desk.api.legacyUsage(days).also { legacy = it }
        }
    }

    fun choose(days: Int) {
        if (desk.locked || days == seat.days) return
        seat.days = days
        report = null
        legacy = null
        pages.clear()
        desk.refresh()
    }
}
