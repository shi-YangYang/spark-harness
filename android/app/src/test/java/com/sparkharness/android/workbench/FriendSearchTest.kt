package com.sparkharness.android.workbench

import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.Reply
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class FriendSearchTest {
    @Test fun searchPagesAndRechecksTheOriginalRelationshipOnlyAfterATap() = exercise {
        val example = pc.answer
        val revoked = AtomicBoolean(false)
        val replaced = AtomicBoolean(false)
        pc.answer = { request ->
            if (request["action"].asString != "friends") example(request)
            else {
                val matches = when (request["query"]?.asString) {
                    null -> (0..33).toList()
                    "林夏" -> (2..32).toList()
                    "@LIN", "@lin" -> listOf(32)
                    else -> emptyList()
                }
                val rows = matches.drop(request["offset"].asInt).take(request["limit"].asInt).joinToString(",") { i ->
                    val id = if (i != 32) "member$i" else if (replaced.get()) "new" else "friend"
                    val account = if (i == 32) "lin" else "lin$i"
                    val name = if (i in 2..32) "林夏" else "成员"
                    val access = if (revoked.get()) """"canAsk":false,"requestRevision":4"""
                        else """"canAsk":true,"taskRevision":3"""
                    """{"id":"$id","name":"$name","handle":"$account","unread":1,$access}"""
                }
                """{"action":"friends","friends":[$rows],"total":${matches.size}}"""
            }
        }
        hub.resume()
        active()
        desk.openPage(Page.FRIENDS)
        active()
        val people = desk.people
        val list = people.list
        val stale = list.position
        val first = list.rows.first()
        assertEquals(30, list.rows.size)
        assertTrue(list.rows.none { it.handle == "lin" })
        people.search("")
        people.search("林")
        people.search(" 林夏 ")
        desk.openAgent(first, stale)
        assertEquals(Page.FRIENDS, desk.page)
        assertFalse(list.loaded)
        active()
        val position = list.position
        desk.more(stale, automatic = true)
        assertNull(desk.work)
        desk.more(position, automatic = true)
        active()
        fun reads() = pc.inputs.filter { it["action"].asString == "friends" }
        assertEquals(listOf(null, "林夏", "林夏"), reads().map { it["query"]?.asString })
        assertEquals(listOf(0, 0, 30), reads().map { it["offset"].asInt })
        assertEquals(31, list.rows.size)
        val target = list.rows.last()
        assertEquals("lin", target.handle)
        assertTrue(target.canAsk)
        assertEquals(0, count("friendHistory"))
        position.index = 29
        desk.seat.saveFriend(target.id, "保留的草稿")
        revoked.set(true)
        desk.openAgent(target, position)
        active()
        val agent = checkNotNull(desk.agent)
        assertEquals("保留的草稿", agent.draft)
        assertEquals("保留的草稿", agent.recoverableDraft)
        assertEquals(4L, agent.restricted?.requestRevision)
        assertFalse(agent.canSend)
        assertEquals(4, reads().size)
        assertEquals("@lin", reads().last()["query"].asString)
        assertEquals(1, reads().last()["limit"].asInt)
        assertEquals(1, count("friendHistory"))
        desk.back()
        active()
        assertEquals(" 林夏 ", people.query)
        assertSame(position, list.position)
        assertEquals(29, position.index)
        assertFalse(list.rows.last().canAsk)

        people.search(" @LIN ")
        active()
        assertEquals("friend", list.rows.single().id)
        replaced.set(true)
        desk.openAgent(list.rows.single())
        active()
        assertNotNull(desk.error)
        assertNull(desk.agent?.friend)
        assertNull(agent.recoverableDraft)
        assertNull(desk.agent?.recoverableDraft)
        assertEquals(1, count("friendHistory"))
        desk.back()
        active()
        assertEquals(" @LIN ", people.query)
        assertEquals("new", list.rows.single().id)
        assertEquals("保留的草稿", desk.seat.friendDrafts["friend"]?.text)
        assertEquals(0, count("friendRead") + count("friendSend") + count("friendAccessRequest"))

        people.search("😀".repeat(80) + "x")
        assertEquals(" @LIN ", people.query)
        people.search("不存在")
        active()
        assertTrue(list.loaded && list.rows.isEmpty())
        people.search("")
        active()
        assertEquals(34, list.total)
        assertFalse(reads().last().has("query"))
        desk.back()
        assertNull(people.query)
        assertEquals(Page.FRIENDS, desk.page)
        leave()
    }

    @Test fun onlyExplicitDesktopRejectionRestoresUnfilteredBrowsingAndKeepsAccessRequests() = exercise {
        val example = pc.answer
        val rejection = AtomicReference("denied")
        pc.answer = { request ->
            if (request["action"].asString != "friends") example(request)
            else if (request.has("query")) """{"action":"error","code":"${rejection.get()}"}"""
            else {
                assertTrue(request["accessRequests"].asBoolean)
                """{"action":"friends","friends":[{"id":"friend","name":"好友","handle":"alex","unread":0,"canAsk":false,"requestRevision":0}],"total":1}"""
            }
        }
        hub.resume()
        active()
        desk.openPage(Page.FRIENDS)
        active()
        val people = desk.people
        val route = relay.reply
        relay.reply = { if (it.route == "mobile/call") Reply("{}", 400) else route(it) }
        people.search("alex")
        active()
        assertEquals(Problem.INVALID_INPUT.hint, desk.error)
        assertTrue(people.canSearch)
        assertFalse(people.list.loaded)
        relay.reply = route
        desk.refresh()
        active()
        assertEquals(Problem.DENIED.hint, desk.error)
        assertEquals("alex", people.query)
        assertTrue(people.canSearch)
        rejection.set("invalid_input")
        desk.refresh()
        active()
        assertNull(desk.error)
        assertNull(people.query)
        assertFalse(people.canSearch)
        assertNotNull(desk.seat.notice)
        assertEquals(0L, people.list.rows.single().requestRevision)
        desk.openAgent(people.list.rows.single())
        active()
        assertEquals(0L, desk.agent?.restricted?.requestRevision)
        assertNull(desk.agent?.recoverableDraft)
        assertEquals(0, count("friendAccessRequest"))
        leave()
    }
}
