package com.sparkharness.android.workbench

import com.sparkharness.android.team.Session
import com.sparkharness.android.team.Target

internal class Sessions(private val desk: Desktop) {
    val list = Pages<Session> { it.id }
    private val seat get() = desk.seat
    val query: String? get() = seat.search.trim().ifEmpty { null }

    suspend fun load(more: Boolean) {
        val workspace = desk.workspace?.id ?: return
        val result = desk.api.sessions(workspace, query, seat.archived, if (more) list.offset else 0)
        list.accept(result.sessions, result.total, more)
    }

    // A deep list is a browsing snapshot. Keep its order while reading. A pin,
    // archive or changed search match requires the desktop to sort/filter anew.
    fun retain(session: Session?): Boolean {
        if (!list.paged) return false
        if (session == null) return desk.loading && list.rows.any { it.id == desk.chat?.target?.sessionId }
        val entry = list.rows.find { it.id == session.id } ?: return false
        if (session.archived != seat.archived || session.pinned != entry.pinned) return false
        val term = query
        if (term != null && entry.title != session.title && !session.title.contains(term, ignoreCase = true)) {
            return false
        }
        return list.update(session)
    }

    fun search(text: String) {
        if (desk.page != Page.SESSIONS || desk.locked || text.length > 160 || seat.search == text) return
        val previous = query
        seat.search = text
        val next = query
        if (previous == next) return
        list.clear()
        desk.refresh(if (next == null) Work.OPEN else Work.SEARCH)
    }

    fun endSearch() {
        seat.searching = false
        search("")
    }

    fun archiveTab(value: Boolean) {
        if (desk.locked || desk.toAttach != null || value == seat.archived) return
        seat.archived = value
        list.clear()
        desk.refresh()
    }

    fun rename(item: Session, title: String) {
        val target = Target(desk.workspace?.id ?: return, item.id)
        desk.write { rename(target, title.trim()) }
    }

    fun pin(item: Session) {
        val target = Target(desk.workspace?.id ?: return, item.id)
        desk.write { pin(target, !item.pinned) }
    }

    fun archive(item: Session) {
        val target = Target(desk.workspace?.id ?: return, item.id)
        desk.write { archive(target, !item.archived) }
    }
}
