package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.Friend
import com.sparkharness.android.team.FriendHistory
import com.sparkharness.android.team.FriendMessage
import com.sparkharness.android.team.History
import com.sparkharness.android.team.Message
import com.sparkharness.android.team.Target
import java.util.UUID

internal enum class Page { SESSIONS, DRAFT, CHAT, FILES, PREVIEW, FRIENDS, AGENT, PROFILE, USAGE }
internal const val UNKNOWN_RESULT = "请先核对上次操作的结果，避免重复提交。"

/** The revision identifies an edit, never a permission. Unbound text can join its first send. */
internal class FriendDraft(val text: String, val taskRevision: Long? = null) {
    val clientId by lazy { UUID.randomUUID().toString() }
}

/** An account narrows the lookup; only the original relationship identifies the conversation. */
internal data class FriendTarget(val id: String, val handle: String)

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
    var recipient by mutableStateOf<Recipient?>(null)
    val session get() = (recipient as? Recipient.Existing)?.target
    var friendTarget: FriendTarget? = null
    var friendQuery by mutableStateOf<String?>(null)
    var pendingFileQuery: String? = null
    var archived by mutableStateOf(false)
    var search by mutableStateOf("")
    var searching by mutableStateOf(false)
    var days by mutableStateOf(0)
    private var needsReview by mutableStateOf(false)
    var uncertain: Boolean
        get() = needsReview
        set(value) {
            needsReview = value
            if (!value) (recipient as? Recipient.Existing)?.sendRequest = null
        }
    val unresolvedSend get() = if (uncertain) (recipient as? Recipient.Existing)?.sendRequest else null
    var notice by mutableStateOf<String?>(null)

    val drafts = mutableStateMapOf<Target, String>()
    val newDrafts = mutableStateMapOf<String, Recipient.New>()
    val friendDrafts = mutableStateMapOf<String, FriendDraft>()
    val readThrough = mutableMapOf<String, Long>()
    var picking by mutableStateOf<ImportTicket?>(null)
    val hasDrafts get() = newDrafts.isNotEmpty() || drafts.isNotEmpty() || friendDrafts.isNotEmpty() ||
        (recipient as? Recipient.Existing)?.answerDraft != null

    fun existing(target: Target) = (recipient as? Recipient.Existing)?.takeIf { it.target == target }
        ?: Recipient.Existing(target, drafts[target].orEmpty())

    // The indexes contain only resumable drafts, never a blank editing buffer.
    fun save(address: Recipient, text: String) {
        address.text = text
        when (address) {
            is Recipient.Existing -> {
                // Even retyping the same words creates a different draft.
                address.sendRequest = null
                drafts.saveText(address.target, text)
            }
            is Recipient.New -> if (text.isBlank()) newDrafts.remove(address.workspaceId) else newDrafts[address.workspaceId] = address
        }
    }

    fun saveFriend(id: String, text: String, taskRevision: Long? = null): FriendDraft {
        if (text.isBlank()) {
            friendDrafts.remove(id)
            return FriendDraft(text)
        }
        return FriendDraft(text, taskRevision).also { friendDrafts[id] = it }
    }

    private fun <K> MutableMap<K, String>.saveText(key: K, text: String) {
        if (text.isBlank()) remove(key) else this[key] = text
    }

    fun clearSearch() {
        search = ""
        searching = false
    }

    fun changeWorkspace(id: String?) {
        allowDefaultWorkspace = false
        workspace = id
        pendingFileQuery = null
        recipient = null
        picking = null
        archived = false
        clearSearch()
    }
}

/** Navigation state for one live query, never saved with account or device data. */
internal class ListPosition {
    var index = 0
    var offsetPx = 0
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
    var position by mutableStateOf(ListPosition())
        private set
    var paged by mutableStateOf(false)
        private set
    val hasMore get() = loaded && offset < total

    fun clear() {
        paged = false
        position = ListPosition()
        rows = emptyList()
        offset = 0
        total = 0
        loaded = false
    }

    /** A replacement for a known entry does not consume another server position. */
    fun update(item: T): Boolean {
        val index = rows.indexOfFirst { id(it) == id(item) }
        if (index == -1) return false
        if (rows[index] != item) rows = rows.toMutableList().apply { this[index] = item }
        return true
    }

    fun accept(items: List<T>, count: Int, more: Boolean) {
        if (!more && paged) position = ListPosition()
        paged = more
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

/** A layout change alone does not mean the reader has left the latest edge. */
internal class TranscriptPosition {
    var following by mutableStateOf(true)
    private var moving = false
    val reading get() = moving || !following

    fun scrolled(moving: Boolean, away: Boolean) {
        this.moving = moving
        if (moving || !away) following = !away
    }
}

internal data class FriendUnread(val missing: Int = 0, val ids: Set<Long> = emptySet())

internal class FriendLog {
    private var pending by mutableStateOf<FriendHistory?>(null)
    val hasPending get() = pending != null
    val loadedTail get() = pending?.messages?.lastOrNull()?.id ?: rows.lastOrNull()?.id
    var rows by mutableStateOf(emptyList<FriendMessage>())
        private set
    var hasEarlier by mutableStateOf(false)
        private set
    var loaded by mutableStateOf(false)
        private set

    fun clear() {
        pending = null
        rows = emptyList()
        hasEarlier = false
        loaded = false
    }

    fun showLatest() {
        val latest = pending ?: return
        pending = null
        accept(latest, earlier = false)
    }

    // A receipt covers the entire prefix, but the directory counts only incoming messages.
    fun unread(friend: Friend?): FriendUnread {
        if (hasPending || friend == null || friend.unread == 0 || rows.isEmpty() || friend.last?.id != rows.last().id) return FriendUnread()
        val incoming = rows.mapNotNull { if (it.mine) null else it.id }
        val missing = friend.unread - incoming.size
        return if (missing > 0) FriendUnread(missing) else FriendUnread(ids = incoming.takeLast(friend.unread).toSet())
    }

    fun accept(result: FriendHistory, earlier: Boolean, reading: Boolean = false) {
        // No forward cursor: keep just the newest disconnected page until an explicit jump.
        val last = rows.lastOrNull()?.id
        val overlap = result.messages.any { it.id == last }
        if (!earlier) {
            if (!overlap && last != null && result.hasMore && result.messages.isNotEmpty() && (reading || hasPending)) {
                pending = result
                return
            }
            pending = null
        }
        val replace = !earlier && (!overlap || !result.hasMore)
        val keep = if (replace) emptyList() else rows
        rows = (keep + result.messages).associateBy { it.id }.toSortedMap().values.toList()
        if (earlier || replace) hasEarlier = result.hasMore
        loaded = true
    }
}
