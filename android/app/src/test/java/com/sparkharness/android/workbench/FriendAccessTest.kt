package com.sparkharness.android.workbench

import com.sparkharness.android.team.AccessRequest
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class FriendAccessTest {
    private val idle = """"canAsk":false,"requestRevision":0"""
    private val pending = """"canAsk":false,"accessRequest":"pending""""

    private suspend fun WorkbenchFlow.openFriend(state: AtomicReference<String>, request: () -> Unit) {
        val example = pc.answer
        pc.answer = { input ->
            when (input["action"].asString) {
                "friends" -> {
                    assertTrue(input["accessRequests"].asBoolean)
                    """{"action":"friends","friends":[{"id":"friend","name":"好友","handle":"alex","unread":1,${state.get()}}],"total":1}"""
                }
                "friendAccessRequest" -> {
                    assertEquals(setOf("action", "friendId", "requestRevision"), input.keySet())
                    assertEquals("friend", input["friendId"].asString)
                    assertEquals(0L, input["requestRevision"].asLong)
                    request()
                    input.toString()
                }
                else -> example(input)
            }
        }
        hub.resume()
        active()
        desk.openPage(Page.FRIENDS)
        active()
        desk.seat.saveFriend("friend", "保留的草稿")
        desk.openAgent(desk.people.list.rows.single())
        active()
    }

    @Test fun requestAndDecisionLeaveHistoryAndDraftIntactUntilAnExplicitSend() = exercise {
        val state = AtomicReference(idle)
        openFriend(state) { state.set(this@FriendAccessTest.pending) }
        val agent = checkNotNull(desk.agent)
        assertEquals(0L, agent.restricted?.requestRevision)
        assertEquals(0, count("friendAccessRequest"))
        val history = agent.log.rows
        agent.requestAccess(0)
        agent.requestAccess(0)
        active()
        assertEquals(AccessRequest.PENDING, agent.restricted?.accessRequest)
        assertEquals("保留的草稿", agent.recoverableDraft)
        assertFalse(agent.canSend)
        agent.requestAccess(0)
        agent.send()
        state.set(""""canAsk":false,"accessRequest":"declined"""")
        desk.refresh()
        active()
        assertEquals(AccessRequest.DECLINED, agent.restricted?.accessRequest)
        assertEquals("保留的草稿", agent.recoverableDraft)
        agent.requestAccess(0)
        state.set(""""canAsk":true,"taskRevision":1""")
        desk.refresh()
        active()
        assertTrue(agent.canSend)
        assertEquals("保留的草稿", agent.draft)
        state.set(""""canAsk":false,"requestRevision":2""")
        desk.refresh()
        active()
        assertEquals(2L, agent.restricted?.requestRevision)
        agent.requestAccess(0)
        agent.send()
        assertFalse(agent.canSend)
        assertEquals(history, agent.log.rows)
        assertEquals(1, count("friendAccessRequest"))
        assertEquals(0, count("friendSend") + count("friendRead"))
        leave()
    }

    @Test fun revokedDraftIsRecoverableVerbatimWithoutGrantingOrRebindingIt() = exercise {
        val state = AtomicReference(""""canAsk":true,"taskRevision":1""")
        openFriend(state) { fail("Recovering a draft must not request access") }
        val agent = checkNotNull(desk.agent)
        val text = "  核对时间\n" + "下一场的安排。".repeat(32) + "\n\t "
        agent.edit(text)
        val original = desk.seat.friendDrafts.getValue(agent.id)
        assertNull(agent.recoverableDraft)

        state.set(""""canAsk":false,"requestRevision":2""")
        desk.refresh()
        active()
        assertEquals(text, agent.recoverableDraft)
        assertFalse(agent.canSend)
        hub.pause()
        assertNull(agent.recoverableDraft)
        hub.resume()
        active()
        val reopened = checkNotNull(desk.agent)
        assertEquals(text, reopened.recoverableDraft)
        assertSame(original, desk.seat.friendDrafts[reopened.id])

        state.set(""""canAsk":true,"taskRevision":3""")
        desk.refresh()
        active()
        assertNull(reopened.recoverableDraft)
        assertEquals(text, reopened.draft)
        assertTrue(reopened.staleDraft)
        assertFalse(reopened.canSend)
        reopened.edit(" \n\t")
        state.set(""""canAsk":false""")
        desk.refresh()
        active()
        assertNotNull(reopened.restricted)
        assertNull(reopened.recoverableDraft)
        assertEquals(0, count("friendAccessRequest") + count("friendSend"))
        leave()
    }

    @Test fun interruptedRequestIsReconciledOnResumeAndNeverReplayed() = exercise {
        val state = AtomicReference(idle)
        val release = CountDownLatch(1)
        openFriend(state) {
            state.set(this@FriendAccessTest.pending)
            release.await(4, TimeUnit.SECONDS)
        }
        val old = checkNotNull(desk.agent)
        old.requestAccess(0)
        until { state.get() == this@FriendAccessTest.pending }
        hub.pause()
        release.countDown()
        hub.resume()
        active()
        old.requestAccess(0)
        assertTrue(hub.seat.uncertain)
        assertEquals(AccessRequest.PENDING, desk.agent?.restricted?.accessRequest)
        assertEquals(1, count("friendAccessRequest"))
        assertEquals(0, count("friendSend"))
        leave()
    }
}
