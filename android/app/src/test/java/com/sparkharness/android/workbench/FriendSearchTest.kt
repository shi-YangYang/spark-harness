package com.sparkharness.android.workbench

import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.Reply
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class FriendSearchTest {
    private fun WorkbenchFlow.namesakes(
        revoked: AtomicBoolean, replaced: AtomicBoolean, absent: AtomicBoolean = AtomicBoolean(false),
    ) {
        val example = pc.answer
        pc.answer = { request ->
            if (request["action"].asString != "friends") example(request)
            else {
                val matches = when (request["query"]?.asString) {
                    null -> (0..33).toList()
                    "林夏" -> (2..32).toList()
                    "@LIN", "@lin" -> listOf(32)
                    else -> emptyList()
                }.filterNot { it == 32 && absent.get() }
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
    }

    private suspend fun WorkbenchFlow.browse() {
        hub.resume()
        active()
        desk.openPage(Page.FRIENDS)
        active()
    }

    private suspend fun WorkbenchFlow.reconnect() {
        hub.pause()
        assertNull(hub.desk)
        hub.resume()
        active()
    }

    @Test fun searchPagesAndRechecksTheOriginalRelationshipOnlyAfterATap() = exercise {
        val revoked = AtomicBoolean(false)
        val replaced = AtomicBoolean(false)
        namesakes(revoked, replaced)
        browse()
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
        assertFalse(agent.canReturnToFriends)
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
        assertNull(desk.error)
        val expired = checkNotNull(desk.agent)
        assertTrue(expired.canReturnToFriends)
        assertNull(desk.agent?.friend)
        assertNull(agent.recoverableDraft)
        assertNull(desk.agent?.recoverableDraft)
        assertEquals(1, count("friendHistory"))
        expired.returnToFriends()
        expired.returnToFriends()
        active()
        assertEquals(Page.FRIENDS, desk.page)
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

    @Test fun missingHistoryAndFailedLookupsAreRetryableUntilTheDirectoryConfirmsRemoval() = exercise {
        browse()
        desk.openAgent(desk.people.list.rows.single())
        active()
        val agent = checkNotNull(desk.agent)
        agent.edit("原稿")
        removed = true // Only friendHistory reports not_found.
        desk.refresh()
        active()
        assertEquals(Problem.NOT_FOUND.hint, desk.error)
        assertFalse(agent.unavailable)
        removed = false
        val original = pc.answer
        for (reply in listOf(
            """{"action":"error","code":"denied"}""",
            """{"action":"friends","friends":[],"total":1}""",
        )) {
            pc.answer = { if (it.has("query")) reply else original(it) }
            desk.refresh()
            active()
            assertNotNull(desk.error)
            assertFalse(agent.unavailable)
            assertFalse(agent.canSend)
        }
        pc.answer = original
        desk.refresh()
        active()
        assertTrue(agent.canSend)
        pc.answer = {
            if (it["action"].asString == "friends") """{"action":"friends","friends":[],"total":0}"""
            else original(it)
        }
        desk.refresh(Work.POLL)
        active()
        assertTrue(agent.canReturnToFriends)
        assertEquals(Page.AGENT, desk.page)
        assertTrue(agent.log.rows.isEmpty())
        assertNull(agent.recoverableDraft)
        assertFalse(agent.canSend)
        agent.edit("")
        agent.returnToFriends()
        active()
        assertEquals(Page.FRIENDS, desk.page)
        assertTrue(desk.people.list.loaded && desk.people.list.rows.isEmpty())
        assertEquals("原稿", desk.seat.friendDrafts["friend"]?.text)
        assertEquals(0, count("friendRead") + count("friendSend") + count("friendAccessRequest"))
        leave()
    }

    @Test fun confirmedRemovalAfterLegacyPagingKeepsTheFilterAndPrioritizesAnUncertainWrite() = exercise {
        val absent = AtomicBoolean(false)
        namesakes(AtomicBoolean(false), AtomicBoolean(false), absent)
        browse()
        desk.people.search(" 林夏 ")
        active()
        val list = desk.people.list
        desk.more(list.position, automatic = true)
        active()
        desk.openAgent(list.rows.last())
        active()
        val agent = checkNotNull(desk.agent)
        val original = pc.answer
        pc.answer = {
            if (it["query"]?.asString == "@lin") """{"action":"error","code":"unsupported"}"""
            else original(it)
        }
        absent.set(true)
        desk.seat.uncertain = true
        desk.refresh(Work.POLL)
        active()
        assertTrue(agent.unavailable)
        assertFalse(agent.canReturnToFriends)
        agent.returnToFriends()
        assertTrue(desk.seat.uncertain)
        assertEquals(Page.AGENT, desk.page)
        desk.seat.uncertain = false
        desk.refresh(catalog = true)
        active()
        agent.returnToFriends()
        assertTrue(list.rows.isEmpty())
        active()
        assertEquals(Page.FRIENDS, desk.page)
        assertEquals(" 林夏 ", desk.people.query)
        assertEquals(30, list.rows.size)
        assertTrue(list.rows.none { it.id == "friend" })
        assertEquals(0, count("friendRead") + count("friendSend") + count("friendAccessRequest"))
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
        browse()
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

    @Test fun reconnectRestoresTheRawFilterWithoutRestoringResultsOrGrants() = exercise {
        val revoked = AtomicBoolean(false)
        val replaced = AtomicBoolean(false)
        namesakes(revoked, replaced)
        browse()
        val raw = " @LIN "
        desk.people.search(raw)
        reconnect() // Before the debounce has run.
        assertEquals(raw, desk.people.query)
        assertEquals("@LIN", pc.inputs.last()["query"].asString)
        val target = desk.people.list.rows.single()
        assertEquals("lin", target.handle)
        desk.openAgent(target)
        active()
        desk.agent!!.edit("保留原稿")
        val before = count("friends")
        revoked.set(true)
        reconnect()
        val probe = pc.inputs.filter { it["action"].asString == "friends" }.drop(before).single()
        assertEquals("@lin", probe["query"].asString)
        assertEquals(1, probe["limit"].asInt)
        assertEquals(0, probe["offset"].asInt)
        assertFalse(desk.people.list.loaded)
        val current = checkNotNull(desk.agent)
        assertEquals(4L, current.restricted?.requestRevision)
        assertEquals("保留原稿", current.recoverableDraft)
        assertFalse(current.canSend)
        assertEquals(2, count("friendHistory"))

        replaced.set(true)
        revoked.set(false)
        reconnect()
        assertEquals(Page.AGENT, desk.page)
        assertTrue(desk.agent!!.canReturnToFriends)
        assertNull(desk.agent?.friend)
        assertFalse(desk.agent!!.log.loaded)
        assertFalse(desk.agent!!.canSend)
        assertEquals(2, count("friendHistory"))
        desk.back()
        active()
        assertEquals(raw, desk.people.query)
        assertEquals("@LIN", pc.inputs.last()["query"].asString)
        assertNull(desk.seat.friendTarget)
        assertEquals("new", desk.people.list.rows.single().id)
        assertEquals("保留原稿", desk.seat.friendDrafts["friend"]?.text)
        assertNull(desk.seat.friendDrafts["new"])
        assertEquals(0, count("friendRead") + count("friendSend") + count("friendAccessRequest"))
        leave()
    }

    @Test fun clearingClosingAndChangingComputerDoNotReviveAPreviousFilter() = exercise {
        browse()
        desk.people.search("联系人")
        desk.people.search("")
        reconnect()
        assertEquals("", desk.people.query)
        assertFalse(pc.inputs.last().has("query"))
        desk.people.search("  ")
        reconnect()
        assertEquals("  ", desk.people.query)
        assertFalse(pc.inputs.last().has("query"))
        desk.people.search("联系人")
        desk.back()
        reconnect()
        assertNull(desk.people.query)
        assertFalse(pc.inputs.last().has("query"))

        desk.people.search("联系人")
        active()
        desk.openAgent(desk.people.list.rows.single())
        active()
        online = listOf(pc.first, pc.second)
        hub.refreshComputers()
        until { hub.computers.size == 2 }
        hub.select(hub.computers.last())
        active()
        assertEquals(pc.second, hub.selected?.id)
        assertEquals(Page.SESSIONS, desk.page)
        assertNull(desk.people.query)
        assertNull(desk.seat.friendTarget)
        desk.openPage(Page.FRIENDS)
        active()
        assertFalse(pc.inputs.last().has("query"))
        desk.people.search("联系人")
        leave()
        assertNull(hub.seat.friendQuery)
    }

    @Test fun reconnectFallsBackOnlyWhenTheDesktopRejectsTheQuery() = exercise {
        browse()
        desk.people.search("联系人")
        active()
        desk.openAgent(desk.people.list.rows.single())
        active()
        desk.agent!!.edit("原稿")
        val normal = pc.answer
        val failure = AtomicReference("busy")
        pc.answer = { input ->
            if (input.has("query")) """{"action":"error","code":"${failure.get()}"}"""
            else normal(input)
        }
        val before = count("friends")
        reconnect()
        assertEquals(Problem.BUSY.hint, desk.error)
        assertEquals(before + 1, count("friends"))
        assertFalse(desk.agent!!.unavailable)
        assertNull(desk.agent?.friend)
        assertFalse(desk.agent!!.canSend)
        assertEquals(1, count("friendHistory"))
        failure.set("unsupported")
        desk.refresh()
        active()
        assertEquals(listOf("@friend", null), pc.inputs.filter { it["action"].asString == "friends" }
            .takeLast(2).map { it["query"]?.asString })
        assertEquals("原稿", desk.agent?.draft)
        assertTrue(desk.agent!!.canSend)
        desk.back()
        active()
        assertFalse(desk.people.canSearch)
        assertNull(desk.people.query)
        assertFalse(pc.inputs.last().has("query"))
        pc.answer = normal
        reconnect()
        assertNull(desk.people.query)
        assertFalse(pc.inputs.last().has("query"))
        assertEquals(0, count("friendRead") + count("friendSend") + count("friendAccessRequest"))
        leave()
    }
}
