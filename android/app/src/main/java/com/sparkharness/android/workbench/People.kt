package com.sparkharness.android.workbench

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.Friend
import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.SparkException
import com.sparkharness.android.team.Workbench
import com.sparkharness.android.team.rejectedFriendOption
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal class People(private val desk: Desktop) {
    val list = Pages<Friend> { it.id }
    private val pageSize = 30
    private var canLookup = true

    // null closes the header; an empty field still browses the ordinary directory.
    val query get() = desk.seat.friendQuery
    var canSearch by mutableStateOf(true)
        private set
    private val term get() = query?.trim()?.ifEmpty { null }

    fun search(text: String?) {
        if (desk.page != Page.FRIENDS || desk.locked || !canSearch || text == query) return
        if (text != null && text.length > 160) return
        val before = term
        desk.seat.friendQuery = text
        if (term == before) return
        list.clear()
        desk.refresh(if (term == null) Work.OPEN else Work.SEARCH)
    }

    suspend fun load(more: Boolean) {
        val filter = term
        val result = try {
            desk.api.friends(if (more) list.offset else 0, pageSize, filter)
        } catch (error: SparkException) {
            if (filter == null || !error.rejectedFriendOption) throw error
            currentCoroutineContext().ensureActive()
            canSearch = false
            desk.seat.friendQuery = null
            list.clear()
            if (desk.seat.notice == null) desk.seat.notice = "搜索好友需要更新电脑版。"
            return load(false)
        }
        list.accept(result.friends, result.total, more)
    }

    // Refresh the visible contact's unread count, preview and grant, not just the
    // (possibly older) metadata from when the conversation was opened.
    suspend fun revisit(id: String) {
        val latest = find(id)
        val renamed = term != null && list.rows.find { it.id == id }?.name != latest?.name
        if (!renamed && latest != null && list.update(latest)) return
        list.clear()
        load(false)
    }

    suspend fun find(id: String, handle: String? = null): Friend? {
        val account = handle ?: list.rows.find { it.id == id }?.handle
        if (account != null && canSearch && canLookup) {
            // The account narrows the read. Only the original friendship may supply a grant.
            try {
                val result = desk.api.friends(limit = 1, query = "@$account")
                if (result.friends.isEmpty() && result.total > 0) throw SparkException(Problem.NOT_FOUND)
                return result.friends.singleOrNull { it.id == id }
            } catch (error: SparkException) {
                if (!error.rejectedFriendOption) throw error
                // Don't retry this probe on this link or close the user's search.
                canLookup = false
            }
        }
        // Probe the last known page first; fall back if newer messages moved it.
        val index = list.rows.indexOfFirst { it.id == id }
        val hint = (index.coerceAtLeast(0) / pageSize) * pageSize
        val probe = if (hint > 0) desk.api.friends(hint, pageSize) else null
        probe?.friends?.find { it.id == id }?.let { return it }
        var offset = 0
        while (true) {
            val result = if (offset == hint && probe != null) probe else desk.api.friends(offset, pageSize)
            result.friends.find { it.id == id }?.let { return it }
            offset += result.friends.size
            if (offset >= result.total) return null
            if (result.friends.isEmpty()) throw SparkException(Problem.NOT_FOUND)
        }
    }
}

internal class Agent(private val desk: Desktop, target: FriendTarget, initial: Friend? = null) {
    val id = target.id
    private val originalHandle = target.handle
    var friend by mutableStateOf(initial)
        private set
    val log = FriendLog()
    val position = TranscriptPosition()
    // Idle work re-emits visible rows. Only confirmed progress survives this visit.
    private var attemptedReadThrough = desk.seat.readThrough[id] ?: 0L
    private var current by mutableStateOf(false)
    // Only a completed directory lookup can confirm absence. An error (even
    // not_found on a message) leaves the relationship unverified instead.
    val unavailable get() = current && friend == null
    val canReturnToFriends get() = active && unavailable && desk.canWrite
    val unread by derivedStateOf { log.unread(friend?.takeIf { current }) }
    var unreadTarget by mutableStateOf<Long?>(null)
        private set
    val hasEarlierUnread get() = log.hasEarlier && unread.missing > 0
    val canLocateUnread get() = hasEarlierUnread && unreadTarget == null && (desk.work == null || desk.work == Work.POLL)
    private var input by mutableStateOf(desk.seat.friendDrafts[id] ?: FriendDraft(""))
    val draft get() = input.text
    private val active get() = desk.agent === this
    private val revision get() = friend?.takeIf { current && it.canAsk }?.taskRevision
    val authorized get() = revision != null
    val staleDraft get() = authorized && input.taskRevision != null && input.taskRevision != revision
    val restricted get() = friend?.takeIf { active && current && log.loaded && !it.canAsk }
    // Seat only indexes non-blank drafts. A previous visit must not recover a replacement edit.
    val recoverableDraft get() = if (restricted != null && desk.seat.friendDrafts[id] === input) draft else null
    val canSend get() = active && desk.canWrite && log.loaded && authorized && !staleDraft && draft.isNotBlank()

    fun returnToFriends() {
        if (canReturnToFriends) desk.back()
    }

    private fun clearConversation() {
        friend = null
        unreadTarget = null
        log.clear()
    }

    suspend fun load(work: Work) {
        if (unavailable) return
        try {
            refresh(work)
        } catch (error: SparkException) {
            if (error.problem == Problem.NOT_FOUND || error.problem == Problem.DENIED) {
                current = false
                clearConversation()
            }
            throw error
        }
    }

    private suspend fun refresh(work: Work) {
        val polling = work == Work.POLL
        if (work == Work.OPEN || polling || !current) {
            val fresh = desk.people.find(id, friend?.handle ?: originalHandle)
            currentCoroutineContext().ensureActive()
            if (!active) return
            friend = fresh
            current = true
            if (fresh == null) {
                // Don't briefly show the expired row or its draft while reloading the same query.
                desk.people.list.clear()
                return clearConversation()
            }
        }
        val latest = friend ?: return
        // Compare with the loaded window, not a preview whose history read may have failed.
        if (polling && log.loaded && latest.last?.id == log.loadedTail) return
        val before = if (work == Work.MORE) log.rows.firstOrNull()?.id else null
        val page = desk.api.friendHistory(id, before)
        // A jump may have replaced the window while its older page was in flight.
        if (before != null && before != log.rows.firstOrNull()?.id) return
        log.accept(page, earlier = before != null, reading = position.reading)
    }

    fun showLatest(): Boolean {
        if (!active || !current || !log.hasPending) return false
        unreadTarget = null
        position.following = true
        log.showLatest()
        return true
    }

    fun edit(value: String) {
        if (!active || unavailable || value == draft) return
        if (value.length > Workbench.MAX_TEXT) {
            desk.error = "问题最多 16,384 字。"
            return
        }
        input = desk.seat.saveFriend(id, value, revision)
    }

    fun requestAccess(revision: Long) {
        val recipient = restricted ?: return
        if (recipient.requestRevision != revision || !desk.canWrite) return
        desk.write {
            try {
                friendAccessRequest(recipient)
            } finally {
                // A receipt is not a grant. Only a fresh directory may enable another action.
                current = false
            }
        }
    }

    fun send() {
        val recipient = friend ?: return
        if (!canSend) return
        // Never bind an unversioned draft just because the directory refreshed.
        if (input.taskRevision == null) input = desk.seat.saveFriend(id, draft, recipient.taskRevision)
        val intent = input
        desk.write {
            try {
                friendSend(recipient, intent.text, intent.clientId)
                if (desk.seat.friendDrafts[id] === intent) edit("")
            } catch (error: SparkException) {
                if (error.problem == Problem.DENIED || error.problem == Problem.NOT_FOUND) current = false
                throw error
            }
        }
    }

    fun earlierUnread() {
        if (!active || !canLocateUnread) return
        val before = log.rows.first().id
        val missing = unread.missing
        desk.request(Work.MORE) {
            load(Work.MORE)
            // This page may start with read messages, or contain only our own.
            val older = log.rows.takeWhile { it.id < before }
            val first = older.filterNot { it.mine }.takeLast(missing).firstOrNull()
            unreadTarget = (first ?: older.firstOrNull())?.id
        }
    }

    fun located(id: Long) {
        if (id == unreadTarget) unreadTarget = null
    }

    /** Never mark merely fetched or off-screen history as read. */
    fun viewed(through: Long) {
        if (!active || unreadTarget != null || through <= attemptedReadThrough || through !in unread.ids) return
        desk.request(Work.READ_RECEIPT) {
            attemptedReadThrough = through
            desk.api.friendRead(id, through)
            if (active) desk.seat.readThrough[id] = through
        }
    }
}
