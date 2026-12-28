package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.Entry
import com.sparkharness.android.team.EntryKind
import com.sparkharness.android.team.Preview

/** A visited folder holds listing metadata, never the content of a file. All IDs
 * are local to this desktop link and are checked again by the PC on each use. */
internal class Browser(private val desk: Desktop) {
    private class Folder(val entry: Entry? = null, val parent: Folder? = null) {
        val list = Pages<Entry> { it.id }
        var incomplete by mutableStateOf(false)
        var query by mutableStateOf("")
        val term: String? get() = query.trim().ifEmpty { null }
        var searching by mutableStateOf(false)
    }

    private var folder by mutableStateOf(Folder())
    val directory get() = folder.entry
    val list get() = folder.list
    val incomplete get() = folder.incomplete
    val query get() = folder.query
    val term get() = folder.term
    val rootQuery get() = query.takeIf { directory == null && searching && term != null }
    var searching: Boolean
        get() = folder.searching
        set(value) { folder.searching = value }
    var selected by mutableStateOf<Entry?>(null)
        private set
    var preview by mutableStateOf<Preview?>(null)
        private set

    fun reset() {
        folder = Folder()
        selected = null
        preview = null
    }

    // The new link's opening read will fetch the first page without another search request.
    fun resumeSearch(text: String) {
        folder.query = text
        searching = true
    }

    suspend fun load(more: Boolean) {
        val workspace = desk.workspace ?: return
        val current = folder
        val page = desk.api.files(
            workspace.id, current.entry?.id, current.term, if (more) current.list.offset else 0,
        )
        current.list.accept(page.entries, page.total, more)
        current.incomplete = page.incomplete
    }

    fun search(text: String) {
        if (desk.page != Page.FILES || desk.locked || text.length > 160 || query == text) return
        val previous = term
        folder.query = text
        val next = term
        if (previous == next) return
        list.clear()
        desk.refresh(if (next == null) Work.OPEN else Work.SEARCH)
    }

    fun open(entry: Entry, source: ListPosition = list.position) {
        if (desk.locked || desk.page != Page.FILES || source !== list.position || entry !in list.rows) return
        if (entry.kind == EntryKind.DIRECTORY) {
            folder = Folder(entry, folder)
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

    fun missingEntry() {
        // Re-read the owning listing on return if the PC no longer knows an ID.
        if (selected != null) list.clear() else folder.parent?.list?.clear()
    }

    fun leavePreview() {
        selected = null
        preview = null
        desk.seat.page = Page.FILES
        restore()
    }

    fun back(): Boolean {
        if (searching) {
            searching = false
            search("")
        } else {
            folder = folder.parent ?: return false
            restore()
        }
        return true
    }

    private fun restore() {
        if (list.loaded) desk.restoreList() else desk.refresh()
    }
}
