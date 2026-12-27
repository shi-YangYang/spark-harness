package com.sparkharness.android.team

internal enum class Change { CHANGED, OUTPUT, RUNNING, QUESTION, APPROVAL, SETTLED, COMPLETED, INTERRUPTED }
internal data class MobileEvent(val target: Target, val kind: Change)
internal data class Updates(
    val cursor: String,
    val events: List<MobileEvent>,
    val reset: Boolean,
    val deferred: Boolean,
    val friendsChanged: Boolean = false,
)

internal data class Interest(val focus: Target? = null, val background: Boolean = false, val friends: Boolean = false)

/** No titles, messages, paths or prompt fields are accepted on this channel. */
internal fun Wire.updates(previous: String?, interest: Interest): Updates {
    val cursor = id("cursor")
    val reset = flag("reset")
    val deferred = optional("deferred", ::flag) ?: false
    val events = list("events", 48) {
        val target = Target(id("workspaceId"), id("sessionId"))
        val kind = enum<Change>("kind")
        protocol(kind != Change.OUTPUT || target == interest.focus)
        protocol(!interest.background || kind != Change.CHANGED)
        MobileEvent(target, kind)
    }
    val friendsChanged = interest.friends && flag("friendsChanged")
    protocol(events.isEmpty() && !friendsChanged || previous != null && cursor != previous && !reset && !deferred)
    protocol(events.distinctBy { it.target }.size == events.size)
    return Updates(cursor, events, reset, deferred, friendsChanged)
}
