package com.sparkharness.android.workbench

import com.sparkharness.android.team.Friend
import com.sparkharness.android.team.FriendHistory
import com.sparkharness.android.team.FriendKind
import com.sparkharness.android.team.FriendMessage
import com.sparkharness.android.team.Problem
import org.junit.Assert.*
import org.junit.Test

class FriendUnreadTest {
    private suspend fun WorkbenchFlow.openHistory(
        last: Int, unread: Int, mine: (Int) -> Boolean = { it % 2 == 1 },
    ): Agent {
        fun message(id: Int): String {
            val kind = if (mine(id)) "ask" else "reply"
            return """{"id":$id,"kind":"$kind","mine":${mine(id)},"createdAt":$id,"text":"第 $id 条"}"""
        }
        val example = pc.answer
        pc.answer = { input ->
            when (input["action"].asString) {
                "friends" -> """{"action":"friends","friends":[{"id":"friend","name":"联系人","handle":"friend",
                    "canAsk":true,"taskRevision":3,"unread":$unread,"last":${message(last)}}],"total":1}"""
                "friendHistory" -> {
                    val end = input["before"]?.asInt?.minus(1) ?: last
                    val start = maxOf(1, end - input["limit"].asInt + 1)
                    val messages = (start..end).joinToString(",") { message(it) }
                    """{"action":"friendHistory","friendId":"friend","messages":[$messages],"hasMore":${start > 1}}"""
                }
                "friendRead" -> """{"action":"friendRead","friendId":"friend","through":${input["through"]}}"""
                else -> example(input)
            }
        }
        hub.resume()
        active()
        desk.openPage(Page.FRIENDS)
        active()
        desk.openAgent(desk.people.list.rows.single())
        active()
        return checkNotNull(desk.agent)
    }

    @Test fun openingAndFillingAGapCannotConfirmTheOldViewport() = exercise {
        val agent = openHistory(last = 35, unread = 17)
        assertEquals(2, agent.unread.missing)
        agent.viewed(35)
        agent.viewed(34)
        active()
        assertEquals(0, count("friendRead"))
        agent.edit("保留草稿")
        agent.earlierUnread()
        agent.earlierUnread()
        active()
        assertEquals(2, count("friendHistory"))
        assertEquals(2L, agent.unreadTarget)
        assertFalse(agent.hasEarlierUnread)
        agent.viewed(34) // The old tail is still laid out while the target is being positioned.
        active()
        assertEquals(0, count("friendRead"))
        agent.located(2)
        agent.viewed(2)
        active()
        agent.viewed(35)
        active()
        assertEquals(2L, hub.seat.readThrough[agent.id])
        agent.viewed(34)
        active()
        assertEquals(listOf(2L, 34L), pc.inputs.filter { it["action"].asString == "friendRead" }.map { it["through"].asLong })
        assertEquals("保留草稿", agent.draft)
        assertEquals(0, count("friendSend") + count("friendAccessRequest"))
        leave()
    }

    @Test fun pollingTheTailCannotRecoverAFailedEarlierPage() = exercise {
        val agent = openHistory(last = 35, unread = 17)
        val normal = pc.answer
        pc.answer = { input ->
            if (input.has("before")) """{"action":"error","code":"busy"}""" else normal(input)
        }
        desk.refresh(Work.MORE)
        active()
        assertEquals(Problem.BUSY.hint, desk.error)
        desk.refresh(Work.POLL)
        active()
        assertEquals(Problem.BUSY.hint, desk.error)
        assertTrue(agent.canLocateUnread)
        assertEquals(2, count("friendHistory"))
        leave()
    }

    @Test fun eachTapAdvancesOnePageEvenThroughOwnMessagesAndSkipsReadHistory() = exercise {
        val agent = openHistory(last = 95, unread = 17) { it in 36..65 || it % 2 == 1 }
        agent.earlierUnread()
        active()
        assertEquals(2, count("friendHistory"))
        assertEquals(36L, agent.unreadTarget)
        agent.located(36)
        assertTrue(agent.hasEarlierUnread)
        agent.viewed(94)
        agent.earlierUnread()
        active()
        assertEquals(3, count("friendHistory"))
        assertEquals(32L, agent.unreadTarget)
        agent.located(32)
        assertFalse(agent.hasEarlierUnread)
        assertTrue(agent.log.hasEarlier)
        desk.refresh(Work.MORE)
        active()
        assertNull(agent.unreadTarget)
        assertEquals(1L, agent.log.rows.first().id)
        agent.viewed(30)
        active()
        assertEquals(0, count("friendRead"))
        leave()
    }

    @Test fun theUnreadSuffixRequiresMatchingSnapshotsAndUsesSenderNotMessageKind() {
        val log = FriendLog()
        val ask = FriendMessage(3, FriendKind.ASK, false, 1, "朋友提问")
        val reply = FriendMessage(5, FriendKind.REPLY, true, 2, "我的 Agent 回复")
        val next = FriendMessage(8, FriendKind.ASK, false, 3, "朋友再问")
        val friend = Friend("friend", "联系人", "friend", 1, true, 3, reply)
        log.accept(FriendHistory(friend.id, listOf(ask, reply), true), false)
        assertTrue(log.unread(friend.copy(unread = 0)).ids.isEmpty())
        assertTrue(log.unread(friend.copy(last = next)).ids.isEmpty())
        assertEquals(setOf(3L), log.unread(friend).ids)
        log.accept(FriendHistory(friend.id, listOf(reply, next), true), false)
        assertTrue(log.unread(friend).ids.isEmpty())
        assertEquals(setOf(8L), log.unread(friend.copy(last = next)).ids)
    }
}
