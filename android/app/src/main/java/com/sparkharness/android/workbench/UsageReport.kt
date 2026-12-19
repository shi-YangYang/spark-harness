package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.Usage
import com.sparkharness.android.team.UsageChannel

internal class UsageReport(private val desk: Desktop) {
    var report by mutableStateOf<Usage?>(null)
        private set
    private val seat get() = desk.seat
    var position by mutableStateOf(ListPosition())
        private set
    var more by mutableStateOf(false)
        private set

    suspend fun load(append: Boolean) {
        val prior = if (append) report?.models.orEmpty() else emptyList()
        val next = desk.api.usage(seat.channel, seat.days, prior.size)
        val models = prior + next.models
        more = next.models.isNotEmpty() && models.size < next.total
        report = next.copy(models = models)
    }

    fun choose(channel: UsageChannel = seat.channel, days: Int = seat.days) {
        if (desk.locked || channel == seat.channel && days == seat.days) return
        seat.channel = channel
        seat.days = days
        report = null
        more = false
        position = ListPosition()
        desk.refresh()
    }
}
