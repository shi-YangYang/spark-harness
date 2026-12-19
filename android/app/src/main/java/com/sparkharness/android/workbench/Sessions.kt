package com.sparkharness.android.workbench

import com.sparkharness.android.team.Session
import com.sparkharness.android.team.Target

internal class Sessions(private val desk: Desktop) {
    val list = Pages<Session> { it.id }
    private val seat get() = desk.seat

    suspend fun load(more: Boolean) {
        val workspace = desk.workspace?.id ?: return
        val result = desk.api.sessions(
            workspace, seat.search.trim().ifEmpty { null }, seat.archived, if (more) list.offset else 0,
        )
        list.accept(result.sessions, result.total, more)
    }

    fun search(text: String) {
        if (desk.locked || text.length > 160 || seat.search == text) return
        seat.search = text
        list.clear()
        desk.refresh(Work.SEARCH)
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

    fun create(modelId: String?, presetId: String?) {
        val workspace = desk.workspace?.id ?: return
        desk.write {
            val created = create(workspace, modelId, presetId)
            seat.clearSearch()
            seat.archived = false
            list.clear()
            desk.enterChat(Target(workspace, created.id), desk.toAttach)
        }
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
        desk.write {
            archive(target, !item.archived)
            seat.notice = if (item.archived) "已恢复到最近会话。" else "会话已归档，可在「已归档」中恢复。"
        }
    }
}
