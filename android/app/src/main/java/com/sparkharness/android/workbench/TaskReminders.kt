package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.Change
import com.sparkharness.android.team.Target
import com.sparkharness.android.team.Updates
import java.util.UUID

internal const val NOTICE_LIFETIME = 30 * 60_000L
internal enum class Alert(val title: String) {
    COMPLETE("任务已完成"), INTERRUPTED("任务已中断"), QUESTION("等待你回答"), APPROVAL("等待你审批"),
}

/** The platform only receives fixed status labels and single-use local tokens. */
internal interface NotificationPort {
    fun permitted(): Boolean
    fun start(run: String): Boolean
    fun stop()
    fun show(id: Int, token: String, alert: Alert): Boolean
    fun dismiss(id: Int)
}

internal data class ReminderOwner(val account: String, val computer: String)

internal class TaskReminders(
    private val platform: NotificationPort?,
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
    private val stopped: () -> Unit,
) {
    private data class Notice(val id: Int, val token: String, val expires: Long)
    private val notices = linkedMapOf<Target, Notice>()
    private var owner: ReminderOwner? = null
    private var previous: String? = null
    private var counter = 1
    var run by mutableStateOf<String?>(null)
        private set
    val enabled get() = run != null
    var hint by mutableStateOf<String?>(null)
        private set
    val needsPermission get() = hint == PERMISSION

    fun enable(current: ReminderOwner, granted: Boolean) {
        if (enabled) return
        if (!granted || platform?.permitted() != true) return disable(PERMISSION)
        val key = UUID.randomUUID().toString()
        run = key
        owner = current
        hint = null
        if (!platform.start(key)) disable(UNAVAILABLE)
    }

    fun check(current: ReminderOwner?): Boolean {
        if (!enabled) return false
        if (owner != current) disable()
        else if (platform?.permitted() != true) disable(PERMISSION)
        return enabled
    }

    fun disable(reason: String? = null) {
        hint = reason
        if (!enabled) return
        run = null
        owner = null
        clear()
        platform?.stop()
        stopped()
    }

    fun clear() {
        previous = null
        notices.values.forEach { platform?.dismiss(it.id) }
        notices.clear()
    }

    private fun remove(target: Target) {
        notices.remove(target)?.let { platform?.dismiss(it.id) }
    }

    fun viewed(target: Target) = remove(target)

    fun update(batch: Updates, visible: Target? = null) {
        if (!enabled) return
        if (batch.reset) clear()
        for ((target, notice) in notices.toMap()) if (notice.expires <= now()) remove(target)
        if (previous == batch.cursor) return
        previous = batch.cursor
        for ((target, change) in batch.events) {
            if (target == visible) { remove(target); continue }
            val alert = when (change) {
                Change.COMPLETED -> Alert.COMPLETE
                Change.INTERRUPTED -> Alert.INTERRUPTED
                Change.QUESTION -> Alert.QUESTION
                Change.APPROVAL -> Alert.APPROVAL
                Change.RUNNING, Change.SETTLED -> { remove(target); continue }
                Change.CHANGED, Change.OUTPUT -> continue
            }
            remove(target)
            if (notices.size >= 8) remove(notices.keys.first())
            val notice = Notice(++counter, UUID.randomUUID().toString(), now() + NOTICE_LIFETIME)
            notices[target] = notice
            if (platform?.show(notice.id, notice.token, alert) != true) return disable(UNAVAILABLE)
        }
    }

    fun consume(current: ReminderOwner?, token: String): Target? {
        if (!check(current)) return null
        val (target, notice) = notices.entries.firstOrNull { it.value.token == token } ?: return null
        remove(target)
        return target.takeIf { notice.expires > now() }
    }

    companion object {
        const val PERMISSION = "通知已关闭。请在系统设置中允许 Spark 发送通知。"
        const val UNAVAILABLE = "暂时无法开启任务提醒，请稍后再试。"
        const val UNSUPPORTED = "请更新电脑版 Spark 后再开启任务提醒。"
    }
}
