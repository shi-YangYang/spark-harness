package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.Entry
import com.sparkharness.android.team.EntryKind
import com.sparkharness.android.team.Preview

/** IDs are link-scoped; even returning to a parent uses its recorded id, never a reconstructed path. */
internal class Browser(private val desk: Desktop) {
    private data class Folder(val entry: Entry, val previousQuery: String)
    private var stack by mutableStateOf(emptyList<Folder>())
    val directory get() = stack.lastOrNull()?.entry
    val list = Pages<Entry> { it.id }
    var incomplete by mutableStateOf(false)
        private set
    var query by mutableStateOf("")
        private set
    var searching by mutableStateOf(false)
    var selected by mutableStateOf<Entry?>(null)
        private set
    var preview by mutableStateOf<Preview?>(null)
        private set

    fun reset() {
        list.clear()
        incomplete = false
        stack = emptyList()
        query = ""
        searching = false
        selected = null
        preview = null
    }

    suspend fun load(more: Boolean) {
        val workspace = desk.workspace ?: return
        val page = desk.api.files(
            workspace.id, directory?.id, query.trim().ifEmpty { null }, if (more) list.offset else 0,
        )
        list.accept(page.entries, page.total, more)
        incomplete = page.incomplete
    }

    fun search(text: String) {
        if (text.length > 160 || desk.locked || query == text) return
        query = text
        list.clear()
        desk.refresh(Work.SEARCH)
    }

    fun open(entry: Entry) {
        if (desk.locked) return
        if (entry.kind == EntryKind.DIRECTORY) {
            stack = stack + Folder(entry, query)
            searching = false
            query = ""
            list.clear()
        } else {
            selected = entry
            desk.seat.page = Page.PREVIEW
        }
        desk.refresh()
    }

    suspend fun preview() {
        val entry = selected ?: return
        val workspace = desk.workspace ?: return
        preview = null
        preview = desk.api.preview(workspace.id, entry.id)
    }

    fun leavePreview() {
        selected = null
        preview = null
        desk.seat.page = Page.FILES
        desk.refresh()
    }

    fun back(): Boolean {
        if (searching) {
            searching = false
            search("")
        } else {
            val folder = stack.lastOrNull() ?: return false
            query = folder.previousQuery
            searching = query.isNotEmpty()
            stack = stack.dropLast(1)
            list.clear()
            desk.refresh()
        }
        return true
    }
}
