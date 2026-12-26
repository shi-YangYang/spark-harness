package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.Friend
import com.sparkharness.android.team.FriendKind
import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.SparkException
import com.sparkharness.android.team.Workbench
import com.sparkharness.android.team.rejectedFriendOption
import java.util.UUID

internal class People(private val desk: Desktop) {
    val list = Pages<Friend> { it.id }
    private val pageSize = 30

    // null closes the header; an empty field still browses the ordinary directory.
    var query by mutableStateOf<String?>(null)
        private set
    var canSearch by mutableStateOf(true)
        private set
    private val term get() = query?.trim()?.ifEmpty { null }

    fun search(text: String?) {
        if (desk.page != Page.FRIENDS || desk.locked || !canSearch || text == query) return
        if (text != null && text.length > 160) return
        val before = term
        query = text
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
            canSearch = false
            query = null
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

    suspend fun find(id: String): Friend? {
        // Checking a live grant must not truncate or reorder the user's directory.
        // Probe the last known page first; fall back if newer messages moved it.
        val index = list.rows.indexOfFirst { it.id == id }
        if (term != null && index >= 0) {
            // Use the account to narrow the read, never as proof of the original friendship.
            val account = "@${list.rows[index].handle}"
            return desk.api.friends(limit = 1, query = account).friends.singleOrNull { it.id == id }
        }
        val hint = (index.coerceAtLeast(0) / pageSize) * pageSize
        val probe = if (hint > 0) desk.api.friends(hint, pageSize) else null
        probe?.friends?.find { it.id == id }?.let { return it }
        var offset = 0
        while (true) {
            val result = if (offset == hint && probe != null) probe else desk.api.friends(offset, pageSize)
            result.friends.find { it.id == id }?.let { return it }
            offset += result.friends.size
            if (result.friends.isEmpty() || offset >= result.total) return null
        }
    }
}

internal class Agent(private val desk: Desktop, val id: String, initial: Friend? = null) {
    var friend by mutableStateOf(initial)
        private set
    val log = FriendLog()
    private var polls = 0
    // Idle work re-emits visible rows. Only confirmed progress survives this visit.
    private var attemptedReadThrough = desk.seat.readThrough[id] ?: 0L
    private var clientId: String? = null
    private var current by mutableStateOf(false)
    var draft by mutableStateOf(desk.seat.friendDrafts[id].orEmpty())
        private set
    private val active get() = desk.agent === this
    val authorized get() = current && friend?.canAsk == true && friend?.taskRevision != null
    val restricted get() = friend?.takeIf { active && current && log.loaded && !it.canAsk }
    val waiting get() = log.rows.lastOrNull()?.let { it.mine && it.kind == FriendKind.ASK } == true
    val canSend get() = active && desk.canWrite && log.loaded && authorized && draft.isNotBlank()

    suspend fun load(work: Work) {
        try {
            refresh(work)
        } catch (error: SparkException) {
            if (error.problem == Problem.NOT_FOUND || error.problem == Problem.DENIED) {
                current = false
                friend = null
                clientId = null
                log.clear()
            }
            throw error
        }
    }

    private suspend fun refresh(work: Work) {
        if (work == Work.OPEN || !current || work == Work.POLL && ++polls % 3 == 0) {
            val latest = desk.people.find(id)
            if (latest?.taskRevision != friend?.taskRevision) clientId = null
            friend = latest
            current = true
        }
        if (friend == null) throw SparkException(Problem.NOT_FOUND)
        val before = if (work == Work.MORE) log.rows.firstOrNull()?.id else null
        val page = desk.api.friendHistory(id, before)
        log.accept(page, before != null)
    }

    fun edit(value: String) {
        if (!active || value == draft) return
        if (value.length > Workbench.MAX_TEXT) {
            desk.error = "问题最多 16,384 字。"
            return
        }
        clientId = null
        draft = value
        desk.seat.saveFriend(id, value)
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
        val text = draft
        val intent = clientId ?: UUID.randomUUID().toString().also { clientId = it }
        desk.write {
            try {
                friendSend(recipient, text, intent)
                if (draft == text) edit("")
            } catch (error: SparkException) {
                if (error.problem == Problem.DENIED || error.problem == Problem.NOT_FOUND) {
                    current = false
                    clientId = null
                }
                throw error
            }
        }
    }

    /** Never mark merely fetched or off-screen history as read. */
    fun viewed(through: Long) {
        if (!active || !log.loaded || friend == null || through <= attemptedReadThrough) return
        if (log.rows.none { it.id == through }) return
        desk.request(Work.READ_RECEIPT) {
            attemptedReadThrough = through
            desk.api.friendRead(id, through)
            if (active) desk.seat.readThrough[id] = through
        }
    }
}
