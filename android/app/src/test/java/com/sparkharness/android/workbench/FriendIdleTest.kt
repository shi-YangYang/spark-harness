package com.sparkharness.android.workbench

import com.sparkharness.android.team.AccessRequest
import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.Reply
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class FriendIdleTest {
    private suspend fun WorkbenchFlow.openFriend(): Agent {
        hub.resume()
        active()
        desk.openPage(Page.FRIENDS)
        active()
        desk.openAgent(desk.people.list.rows.single())
        active()
        return checkNotNull(desk.agent)
    }

    private suspend fun WorkbenchFlow.poll() {
        desk.refresh(Work.POLL)
        active()
    }

    @Test fun firstDirectoryReadRecoversButPollingCannotDismissAnEditMadeDuringTheRead() = exercise {
        val normal = pc.answer
        val release = CountDownLatch(1)
        pc.answer = { input ->
            when {
                input["action"].asString != "friends" -> normal(input)
                count("friends") == 1 -> """{"action":"error","code":"busy"}"""
                input.has("query") && count("friendHistory") > 0 -> {
                    release.await(4, TimeUnit.SECONDS)
                    """{"action":"error","code":"busy"}"""
                }
                else -> normal(input)
            }
        }
        hub.resume()
        active()
        desk.openPage(Page.FRIENDS)
        active()
        assertEquals(Problem.BUSY.hint, desk.error)
        desk.refresh(Work.POLL)
        assertEquals(Problem.BUSY.hint, desk.error)
        active()
        assertNull(desk.error)
        desk.openAgent(desk.people.list.rows.single())
        active()
        val agent = checkNotNull(desk.agent)
        agent.edit("保留草稿")
        desk.refresh(Work.POLL)
        until { pc.inputs.last().has("query") }
        agent.edit("a".repeat(16_385))
        release.countDown()
        active()
        assertEquals("问题最多 16,384 字。", desk.error)
        pc.answer = normal
        poll()
        assertEquals("问题最多 16,384 字。", desk.error)
        assertEquals("保留草稿", agent.draft)
        desk.error = null
        poll()
        assertNull(desk.error)
        assertEquals(0, count("friendSend"))
        leave()
    }

    @Test fun onlyTheReadAfterAnAcknowledgedSendCanRecoverByPolling() = exercise {
        val normal = pc.answer
        val readFailure = AtomicReference<String?>()
        pc.answer = { input ->
            val action = input["action"].asString
            val failure = when {
                action == "friendSend" && count("friendSend") == 1 -> "busy"
                action == "friends" -> readFailure.getAndSet(null)
                else -> null
            }
            if (failure == null) normal(input) else """{"action":"error","code":"$failure"}"""
        }
        val agent = openFriend()
        agent.edit("请核对")
        agent.send()
        active()
        assertEquals(Problem.BUSY.hint, desk.error)
        readFailure.set("unavailable")
        poll()
        assertEquals(Problem.BUSY.hint, desk.error)
        poll()
        assertEquals(Problem.BUSY.hint, desk.error)
        assertEquals("请核对", agent.draft)
        readFailure.set("busy")
        agent.send()
        active()
        assertEquals("", agent.draft)
        assertEquals(Problem.BUSY.hint, desk.error)
        poll()
        assertNull(desk.error)
        assertEquals(2, count("friendSend"))
        leave()
    }

    @Test fun openingFromTheDirectoryRetriesABusyLookupWithoutUsingTheOldGrant() = exercise {
        val normal = pc.answer
        pc.answer = { input ->
            if (input["query"]?.asString == "@friend" && count("friends") == 2)
                """{"action":"error","code":"busy"}"""
            else normal(input)
        }
        val agent = openFriend()
        assertEquals(Problem.BUSY.hint, desk.error)
        assertFalse(agent.authorized)
        assertEquals(0, count("friendHistory"))
        desk.refresh()
        active()
        assertNull(desk.error)
        assertTrue(agent.authorized)
        assertEquals(1, count("friendHistory"))
        desk.back()
        active()
        val reads = pc.inputs.filter { it["action"].asString == "friends" }
        assertEquals(listOf(null, "@friend", "@friend", null), reads.map { it["query"]?.asString })
        assertEquals(listOf(30, 1, 1, 30), reads.map { it["limit"].asInt })
        assertEquals(0, count("friendRead") + count("friendAccessRequest") + count("friendSend"))
        leave()
    }

    @Test fun pollingRefreshesUnreadAndAccessButNeverAdoptsAReplacementRelationship() = exercise {
        val agent = openFriend()
        val normal = pc.answer
        val state = AtomicReference(""""id":"friend","canAsk":false,"accessRequest":"pending"""")
        pc.answer = { input ->
            if (!input.has("query")) normal(input)
            else """{"action":"friends","friends":[{"name":"联系人","handle":"friend","unread":0,${state.get()},
                "last":{"id":10,"kind":"reply","mine":false,"createdAt":1,"text":"完成"}}],"total":1}"""
        }
        agent.edit("保留这份问题")
        assertEquals(setOf(10L), agent.unread.ids)
        poll()
        assertEquals(AccessRequest.PENDING, agent.restricted?.accessRequest)
        assertTrue(agent.unread.ids.isEmpty())
        assertFalse(agent.canSend)
        state.set(""""id":"friend","canAsk":true,"taskRevision":5""")
        poll()
        assertTrue(agent.staleDraft)
        state.set(""""id":"new","canAsk":true,"taskRevision":3""")
        poll()
        assertNull(agent.friend)
        assertFalse(agent.log.loaded)
        assertFalse(agent.canSend)
        assertEquals("保留这份问题", agent.draft)
        val queries = pc.inputs.filter { it.has("query") }
        assertEquals(4, queries.size)
        assertTrue(queries.all { it["query"].asString == "@friend" && it["limit"].asInt == 1 })
        assertEquals(1, count("friendHistory"))
        assertEquals(0, count("friendRead") + count("friendAccessRequest") + count("friendSend"))
        leave()
    }

    @Test fun aFailedHistoryReadCannotMakeThePreviewTheLoadedTail() = exercise {
        val agent = openFriend()
        val normal = pc.answer
        val next = """{"id":12,"kind":"reply","mine":false,"createdAt":3,"text":"新答复"}"""
        pc.answer = { input ->
            when {
                input.has("query") -> """{"action":"friends","friends":[{"id":"friend","name":"联系人","handle":"friend",
                    "unread":1,"canAsk":true,"taskRevision":3,"last":$next}],"total":1}"""
                input["action"].asString != "friendHistory" || input.has("before") || count("friendHistory") == 1 -> normal(input)
                count("friendHistory") == 2 -> """{"action":"error","code":"busy"}"""
                else -> """{"action":"friendHistory","friendId":"friend","messages":[$next],"hasMore":true}"""
            }
        }
        poll()
        assertEquals(Problem.BUSY.hint, desk.error)
        assertEquals(12L, agent.friend?.last?.id)
        assertEquals(10L, agent.log.rows.last().id)
        assertTrue(agent.unread.ids.isEmpty())
        poll()
        assertNull(desk.error)
        assertEquals(12L, agent.log.rows.last().id)
        assertEquals(setOf(12L), agent.unread.ids)
        desk.refresh(Work.MORE)
        active()
        assertEquals(12L, pc.inputs.last()["before"].asLong)
        poll()
        assertEquals(listOf(10L, 12L), agent.log.rows.map { it.id })
        assertEquals(4, count("friendHistory"))
        leave()
    }

    @Test fun readingKeepsOnePendingTailWithoutPollingItAgainOrSplicingALateOlderPage() = exercise {
        val normal = pc.answer
        val last = AtomicReference(36)
        val release = CountDownLatch(1)
        fun message(id: Int): String {
            val mine = id % 2 == 1
            val kind = if (mine) "ask" else "reply"
            return """{"id":$id,"kind":"$kind","mine":$mine,"createdAt":$id,"text":"第 $id 条"}"""
        }
        pc.answer = { input ->
            val latest = last.get()
            when (input["action"].asString) {
                "friends" -> """{"action":"friends","friends":[{"id":"friend","name":"联系人","handle":"friend",
                    "canAsk":true,"taskRevision":3,"unread":${(latest - 36) / 2},"last":${message(latest)}}],"total":1}"""
                "friendHistory" -> {
                    val before = input["before"]?.asInt
                    if (before == 7) release.await(4, TimeUnit.SECONDS)
                    val end = before?.minus(1) ?: latest
                    val start = maxOf(1, end - input["limit"].asInt + 1)
                    val messages = (start..end).joinToString(",") { message(it) }
                    """{"action":"friendHistory","friendId":"friend","messages":[$messages],"hasMore":${start > 1}}"""
                }
                else -> normal(input)
            }
        }
        val agent = openFriend()
        val original = agent.log.rows
        agent.position.scrolled(moving = true, away = true)
        agent.position.scrolled(moving = false, away = true)
        last.set(70)
        poll()
        poll()
        assertEquals(2, count("friendHistory"))
        assertTrue(agent.log.hasPending)
        assertSame(original, agent.log.rows)
        assertFalse(agent.hasEarlierUnread)
        agent.viewed(70)
        active()
        assertEquals(0, count("friendRead"))

        // Reaching the end of the old window does not opt in to the new one.
        agent.position.scrolled(moving = false, away = false)
        last.set(72)
        poll()
        poll()
        assertSame(original, agent.log.rows)
        assertEquals(3, count("friendHistory"))
        desk.refresh(Work.MORE)
        until { count("friendHistory") == 4 }
        assertEquals(7L, pc.inputs.last()["before"].asLong)
        assertTrue(agent.showLatest())
        release.countDown()
        active()
        assertFalse(agent.log.hasPending)
        assertEquals((43L..72L).toList(), agent.log.rows.map { it.id })
        assertEquals(3, agent.unread.missing)
        agent.viewed(72)
        active()
        assertEquals(0, count("friendRead"))
        agent.earlierUnread()
        active()
        assertEquals(43L, pc.inputs.last()["before"].asLong)
        assertEquals(38L, agent.unreadTarget)
        agent.located(38)

        last.set(106)
        agent.position.scrolled(moving = true, away = true)
        poll()
        assertTrue(agent.log.hasPending)
        hub.pause()
        hub.resume()
        active()
        assertFalse(agent.showLatest())
        val resumed = checkNotNull(desk.agent)
        assertFalse(resumed.log.hasPending)
        assertEquals(106L, resumed.log.rows.last().id)
        assertEquals(0, count("friendRead") + count("friendSend") + count("friendAccessRequest"))
        leave()
    }

    @Test fun onlySuccessfullyLoadedEmptyHistoryMayBeSkippedAndOnlyOnPoll() = exercise {
        val normal = pc.answer
        pc.answer = { input ->
            when (input["action"].asString) {
                "friends" -> """{"action":"friends","friends":[{"id":"friend","name":"联系人","handle":"friend",
                    "unread":0,"canAsk":true,"taskRevision":3}],"total":1}"""
                "friendHistory" -> if (count("friendHistory") == 1) """{"action":"error","code":"busy"}"""
                    else """{"action":"friendHistory","friendId":"friend","messages":[],"hasMore":false}"""
                else -> normal(input)
            }
        }
        val agent = openFriend()
        assertFalse(agent.log.loaded)
        assertEquals(Problem.BUSY.hint, desk.error)
        poll()
        assertNull(desk.error)
        assertTrue(agent.log.loaded)
        poll()
        assertEquals(2, count("friendHistory"))
        desk.refresh()
        active()
        assertEquals(3, count("friendHistory"))
        agent.edit("请确认")
        agent.send()
        active()
        assertEquals(4, count("friendHistory"))
        hub.pause()
        hub.resume()
        active()
        assertEquals(5, count("friendHistory"))
        assertEquals(1, count("friendSend"))
        leave()
    }

    @Test fun onlyADesktopRejectionStopsAutomaticQueriesAndKeepsManualSearchUsable() = exercise {
        val normal = pc.answer
        pc.answer = { input ->
            if (input["query"]?.asString == "@friend") """{"action":"error","code":"unsupported"}"""
            else normal(input)
        }
        val agent = openFriend()
        assertEquals(listOf(null, "@friend", null), pc.inputs.filter { it["action"].asString == "friends" }
            .map { it["query"]?.asString })
        val route = relay.reply
        relay.reply = { if (it.route == "mobile/call") Reply("{}", 400) else route(it) }
        poll()
        assertEquals(Problem.INVALID_INPUT.hint, desk.error)
        relay.reply = route
        poll()
        poll()
        assertTrue(agent.authorized)
        assertEquals(1, count("friendHistory"))
        assertEquals(1, pc.inputs.count { it.has("query") })
        assertTrue(pc.inputs.takeLast(2).all { it["action"].asString == "friends" && !it.has("query") })
        desk.back()
        active()
        desk.people.search("联系人")
        active()
        assertEquals("联系人", pc.inputs.last()["query"].asString)
        assertEquals("friend", desk.people.list.rows.single().id)
        leave()
    }
}
