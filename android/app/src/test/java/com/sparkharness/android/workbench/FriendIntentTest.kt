package com.sparkharness.android.workbench

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

class FriendIntentTest {
    private suspend fun WorkbenchFlow.openFriend(): Agent {
        desk.openPage(Page.FRIENDS)
        active()
        desk.openAgent(desk.people.list.rows.single())
        active()
        return checkNotNull(desk.agent)
    }

    private fun WorkbenchFlow.sends() = pc.inputs.filter { it["action"].asString == "friendSend" }

    @Test fun missingReceiptKeepsOneIntentAcrossNavigationAndReconnectUntilExplicitRetry() = exercise {
        val example = pc.answer
        pc.answer = { input ->
            if (input["action"].asString == "friendSend" && count("friendSend") == 1) {
                """{"action":"friendSend","friendId":"friend"}"""
            } else example(input)
        }
        hub.resume()
        active()
        val first = openFriend()
        first.edit("请确认时间")
        first.send()
        active()
        assertTrue(hub.seat.uncertain)
        desk.back()
        active()
        val reopened = openFriend()
        assertFalse(reopened.canSend)
        reopened.send()
        hub.pause()
        hub.resume()
        active()
        val retry = checkNotNull(desk.agent)
        assertEquals("请确认时间", retry.draft)
        assertFalse(retry.canSend)
        retry.send()
        hub.seat.uncertain = false
        desk.refresh(catalog = true)
        active()
        assertEquals(1, count("friendSend"))
        assertTrue(retry.canSend)
        retry.edit(retry.draft)
        retry.send()
        active()
        val calls = sends()
        assertEquals(2, calls.size)
        assertEquals(calls.first(), calls.last())
        assertEquals("", retry.draft)
        assertFalse(hub.seat.hasDrafts)

        retry.edit("请确认时间")
        retry.send()
        active()
        assertEquals(3, count("friendSend"))
        assertNotEquals(calls.first()["clientId"], sends().last()["clientId"])
        leave()
    }

    private fun WorkbenchFlow.changingGrant(): AtomicInteger {
        val example = pc.answer
        val revision = AtomicInteger(3)
        pc.answer = { input ->
            if (input["action"].asString == "friends") {
                example(input).replace(""""taskRevision":3""", """"taskRevision":${revision.get()}""")
            } else example(input)
        }
        return revision
    }

    @Test fun clearedAndSentBuffersDoNotBecomeStaleWhenTheGrantChangesInPlace() = exercise {
        val revision = changingGrant()
        hub.resume()
        active()
        val agent = openFriend()

        suspend fun replaceGrant(expectedText: String) {
            val next = revision.addAndGet(2)
            desk.refresh()
            active()
            assertSame(agent, desk.agent)
            assertEquals(next.toLong(), agent.friend?.taskRevision)
            assertEquals(expectedText, agent.draft)
            assertFalse(hub.seat.hasDrafts)
            assertFalse(agent.staleDraft)
            assertFalse(agent.canSend)
        }

        agent.edit("已发送的问题")
        agent.send()
        active()
        assertEquals(1, count("friendSend"))
        replaceGrant("")
        for (blank in listOf("", "  \n\t")) {
            agent.edit("手动清除的问题")
            agent.edit(blank)
            replaceGrant(blank)
        }
        assertEquals(1, count("friendSend"))
        leave()
    }

    @Test fun aReplacementGrantNeedsARealEditEvenBeforeTheFirstSend() = exercise {
        val revision = changingGrant()
        hub.resume()
        active()
        val first = openFriend()
        first.edit("需要改期吗")
        revision.set(5)
        desk.refresh()
        active()
        assertTrue(first.staleDraft)
        assertFalse(first.canSend)
        first.send()
        val reopened = openFriend()
        assertEquals("需要改期吗", reopened.draft)
        reopened.edit("需要改期吗")
        assertTrue(reopened.staleDraft)
        reopened.send()
        assertEquals(0, count("friendSend"))
        reopened.edit("改到后天行吗")
        assertFalse(reopened.staleDraft)
        assertTrue(reopened.canSend)
        reopened.send()
        active()
        val request = sends().single()
        assertEquals(5L, request["taskRevision"].asLong)
        assertEquals("改到后天行吗", request["text"].asString)
        assertFalse(hub.seat.hasDrafts)
        leave()
    }

    @Test fun aReceiptClearsOnlyItsOwnEditEvenIfTheTextMatchesAgain() = exercise {
        hub.resume()
        active()
        desk.seat.saveFriend("friend", "原文")
        val agent = openFriend()
        assertTrue(agent.canSend)
        agent.send()
        agent.edit("改过")
        agent.edit("原文")
        active()
        assertEquals("原文", agent.draft)
        assertTrue(agent.canSend)
        agent.send()
        active()
        val calls = sends()
        assertEquals(2, calls.size)
        assertNotEquals(calls.first()["clientId"], calls.last()["clientId"])
        assertFalse(hub.seat.hasDrafts)
        leave()
    }
}
