package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.FriendHistory
import com.sparkharness.android.team.FriendMessage
import com.sparkharness.android.team.History
import com.sparkharness.android.team.Message
import com.sparkharness.android.team.Target
import com.sparkharness.android.team.UsageChannel

internal enum class Page { SESSIONS, CHAT, FILES, PREVIEW, FRIENDS, AGENT, PROFILE, USAGE }
internal const val UNKNOWN_RESULT = "上次操作可能已提交。请先核对电脑上的结果，不要重复提交。"

/** Only in memory, shared across brief interruptions of this particular computer registration.
 * File references, pictures, prompts, grants and chat history never belong here. */
internal class Seat {
    var workspace by mutableStateOf<String?>(null)
        private set
    // Only a new seat may enter the first available default. A removed selection
    // stays unselected across refreshes and new links to this same computer.
    var allowDefaultWorkspace = true
        private set
    var page by mutableStateOf(Page.SESSIONS)
    var session by mutableStateOf<Target?>(null)
    var friendId by mutableStateOf<String?>(null)
    var archived by mutableStateOf(false)
    var search by mutableStateOf("")
    var searching by mutableStateOf(false)
    var days by mutableStateOf(7)
    var channel by mutableStateOf(UsageChannel.PERSONAL)
    var uncertain by mutableStateOf(false)
    var notice by mutableStateOf<String?>(null)

    val drafts = mutableStateMapOf<Target, String>()
    val friendDrafts = mutableStateMapOf<String, String>()
    val readThrough = mutableMapOf<String, Long>()
    var picking by mutableStateOf<ImportTicket?>(null)
    val hasDrafts get() = drafts.values.any { it.isNotEmpty() } || friendDrafts.values.any { it.isNotEmpty() }

    fun clearSearch() {
        search = ""
        searching = false
    }

    fun changeWorkspace(id: String?) {
        allowDefaultWorkspace = false
        workspace = id
        session = null
        picking = null
        archived = false
        clearSearch()
    }
}

/** Advance by the actual server window, not the number of distinct local items. */
internal class Pages<T>(private val id: (T) -> String) {
    var rows by mutableStateOf(emptyList<T>())
        private set
    var total by mutableStateOf(0)
        private set
    var offset by mutableStateOf(0)
        private set
    var loaded by mutableStateOf(false)
        private set
    val hasMore get() = loaded && offset < total

    fun clear() {
        rows = emptyList()
        offset = 0
        total = 0
        loaded = false
    }

    fun accept(items: List<T>, count: Int, more: Boolean) {
        val combined = if (more) rows + items else items
        rows = combined.associateBy(id).values.toList()
        val consumed = (if (more) offset else 0) + items.size
        offset = if (items.isEmpty()) count else consumed
        total = count
        loaded = true
    }
}

internal class Transcript {
    var rows by mutableStateOf(emptyList<Message>())
        private set
    var hasEarlier by mutableStateOf(false)
        private set
    var catchingUp by mutableStateOf(false)
        private set
    var loaded by mutableStateOf(false)
        private set
    val oldest get() = rows.firstOrNull { !it.partial }?.index
    val newest get() = rows.lastOrNull { !it.partial }?.index

    fun clear() {
        rows = emptyList()
        hasEarlier = false
        catchingUp = false
        loaded = false
    }

    fun accept(result: History, earlier: Boolean) {
        val fresh = newest == null && !earlier
        val base = if (fresh) emptyList() else rows.filterNot { it.partial }
        val durable = (base + result.messages.filterNot { it.partial }).associateBy { it.index }.toSortedMap()
        // Provisional text may vanish, share an index, or change between attempts.
        val preview = (if (earlier) rows else result.messages).lastOrNull { it.partial }
        rows = durable.values.toList() + listOfNotNull(preview)
        if (earlier || fresh) hasEarlier = result.hasMore
        if (!earlier) catchingUp = !fresh && result.hasMore
        loaded = true
    }
}

internal class FriendLog {
    var rows by mutableStateOf(emptyList<FriendMessage>())
        private set
    var hasEarlier by mutableStateOf(false)
        private set
    var loaded by mutableStateOf(false)
        private set

    fun clear() {
        rows = emptyList()
        hasEarlier = false
        loaded = false
    }

    fun accept(result: FriendHistory, earlier: Boolean) {
        // This endpoint has no forward cursor. Don't silently join disjoint windows.
        val overlap = rows.isNotEmpty() && result.messages.any { it.id == rows.last().id }
        val replace = !earlier && (!overlap || !result.hasMore)
        val keep = if (replace) emptyList() else rows
        rows = (keep + result.messages).associateBy { it.id }.toSortedMap().values.toList()
        if (earlier || replace) hasEarlier = result.hasMore
        loaded = true
    }
}
