package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.Friend
import com.sparkharness.android.team.FriendKind
import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.SparkException
import com.sparkharness.android.team.Workbench
import java.util.UUID

internal class People(private val desk: Desktop) {
    val list = Pages<Friend> { it.id }

    suspend fun load(more: Boolean) {
        val result = desk.api.friends(if (more) list.offset else 0)
        list.accept(result.friends, result.total, more)
    }

    suspend fun find(id: String): Friend? {
        load(false)
        while (list.hasMore && list.rows.none { it.id == id }) load(true)
        return list.rows.find { it.id == id }
    }
}

internal class Agent(private val desk: Desktop, val id: String, initial: Friend? = null) {
    var friend by mutableStateOf(initial)
        private set
    val log = FriendLog()
    private var polls = 0
    private var clientId: String? = null
    private var current by mutableStateOf(false)
    val draft get() = desk.seat.friendDrafts[id].orEmpty()
    val authorized get() = current && friend?.canAsk == true && friend?.taskRevision != null
    val waiting get() = log.rows.lastOrNull()?.let { it.mine && it.kind == FriendKind.ASK } == true
    val canSend get() = desk.canWrite && log.loaded && authorized && draft.isNotBlank()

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
        if (value == draft) return
        if (value.length > Workbench.MAX_TEXT) {
            desk.error = "问题最多 16,384 字。"
            return
        }
        clientId = null
        if (value.isEmpty()) desk.seat.friendDrafts.remove(id) else desk.seat.friendDrafts[id] = value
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
        if (desk.agent !== this || !log.loaded || friend == null || through <= (desk.seat.readThrough[id] ?: 0)) return
        if (log.rows.none { it.id == through }) return
        desk.request(Work.READ_RECEIPT) {
            desk.seat.readThrough[id] = through
            desk.api.friendRead(id, through)
        }
    }
}
