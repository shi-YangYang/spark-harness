package com.sparkharness.android.workbench

import com.sparkharness.android.team.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Drive the real foreground owner and encrypted Workbench over C1's isolated loopback fixture. */
class WorkbenchFlowTest {
    private class Flow(val relay: TestRelay, scope: CoroutineScope) {
        val pc = DesktopFixture(relay)
        val hub = Hub(relay.client, scope)
        val desk get() = checkNotNull(hub.desk)
        val chat get() = checkNotNull(desk.chat)
        val target = Target("w", "s")
        @Volatile var online = listOf(pc.first)
        @Volatile var pending = false
        @Volatile var removed = false
        @Volatile var revoke = false
        @Volatile var onSend: (() -> Unit)? = null

        init {
            relay.vault.value = relay.token
            relay.reply = { request ->
                when {
                    revoke && request.authenticated -> Reply("{}", 401)
                    request.route == "mobile/computers" -> {
                        val rows = online.joinToString(",") { """{"id":"$it","name":"电脑"}""" }
                        Reply("""{"computers":[$rows]}""")
                    }
                    else -> pc.route(request)
                }
            }
            val example = pc.answer
            val item = """{"id":"s","modelId":"m","title":"问题","updatedAt":1700000000001,"running":false}"""
            pc.answer = { input ->
                val action = input["action"].asString
                when {
                    removed && action in setOf("history", "friendHistory") ->
                        """{"action":"error","code":"not_found"}"""
                    action == "history" -> """{"action":"history","session":$item,"messages":[],"hasMore":false}"""
                    action == "pending" && !pending -> """{"action":"pending","session":$item}"""
                    action == "send" -> {
                        onSend?.invoke()
                        example(input)
                    }
                    else -> example(input)
                }
            }
        }

        fun count(action: String) = pc.inputs.count { it["action"].asString == action }

        suspend fun until(check: () -> Boolean) {
            withTimeout(5_000) { while (!check()) delay(10) }
        }

        suspend fun active() = until { hub.desk != null && desk.work == null }
        suspend fun open() {
            hub.resume()
            active()
            desk.openChat("s")
            active()
        }

        suspend fun leave() {
            hub.logout()
            until { hub.auth == Auth.SIGNED_OUT && hub.canDingTalk }
        }
    }

    private fun exercise(test: suspend Flow.() -> Unit) = runBlocking {
        withTimeout(18_000) {
            TestRelay().use { relay ->
                val flow = Flow(relay, this)
                try { flow.test() } finally { flow.hub.pause() }
            }
        }
    }

    @Test fun autoConnectsOnlyTheFirstSoleRegistrationAndNeverCarriesDraftsToAnother() = exercise {
        open()
        assertEquals(pc.first, hub.selected?.id)
        chat.edit("未发送")
        hub.pause()
        online = listOf(pc.second)
        hub.resume()
        until { !hub.checking && hub.computers.singleOrNull()?.id == pc.second }
        assertNull(hub.desk)
        assertEquals(pc.first, hub.selected?.id)
        assertEquals("未发送", hub.seat.drafts[target])
        assertEquals(1, relay.ledger.count { it.route == "mobile/connect" })
        hub.select(hub.computers.single())
        active()
        assertEquals(pc.second, hub.selected?.id)
        assertFalse(hub.seat.hasDrafts)
        assertNull(hub.seat.session)
        assertEquals(0, count("send"))
        leave()
        assertNull(relay.vault.value)
        assertNull(hub.account)
    }

    @Test fun multipleSameNameComputersRequireChoiceAndRevocationClearsPrivateContent() = exercise {
        online = listOf(pc.first, pc.second)
        hub.resume()
        until { !hub.checking && hub.computers.size == 2 }
        assertNull(hub.desk)
        assertEquals(0, relay.ledger.count { it.route == "mobile/connect" })
        hub.select(hub.computers.last())
        active()
        assertEquals(pc.second, hub.selected?.id)
        desk.openChat("s")
        active()
        chat.edit("未发送")
        revoke = true
        hub.refreshComputers()
        until { hub.auth == Auth.SIGNED_OUT && hub.canDingTalk }
        assertNull(hub.selected)
        assertNull(hub.account)
        assertNull(hub.desk)
        assertNull(relay.vault.value)
        assertFalse(hub.seat.hasDrafts)
    }

    @Test fun returningFromTheSystemPickerRevalidatesAndOnlyInsertsIntoTheOriginalTarget() = exercise {
        open()
        chat.edit("草稿")
        assertTrue(chat.beginImport(ImportKind.TEXT))
        val oldChat = chat
        val ticket = hub.seat.picking!!
        hub.pause()
        hub.document { LocalInput.Text("所选文字") }
        hub.resume()
        active()
        oldChat.insert(ticket)
        assertNotSame(oldChat, chat)
        assertEquals("草稿", chat.draft)
        chat.insert(ticket)
        chat.insert(ticket)
        assertEquals("草稿\n所选文字", chat.draft)
        assertNull(hub.seat.picking)
        assertTrue(chat.beginImport(ImportKind.IMAGE))
        desk.back()
        hub.document { error("A late result must not be read") }
        active()
        assertNull(hub.seat.picking)
        assertEquals(0, count("send"))
        leave()
    }

    @Test fun duplicateSendAndPromptResponsesAreSingleFlightAndCannotBeReplayed() = exercise {
        open()
        chat.edit("问题")
        assertTrue(chat.canSend)
        chat.send()
        chat.send()
        active()
        assertEquals(1, count("send"))
        assertEquals("", chat.draft)
        pending = true
        desk.refresh()
        active()
        val prompt = chat.prompt!!
        chat.answers!!.select(0, 0)
        desk.refresh()
        active()
        assertTrue(chat.answers!!.complete)
        val answer = chat.answers!!.answer()
        chat.respond(prompt, answer)
        chat.respond(prompt, answer)
        active()
        assertNull(chat.prompt)
        chat.respond(prompt, answer)
        assertEquals(1, count("respond"))
        leave()
    }

    @Test fun missingTargetsRevokeVisiblePromptsAndFriendActionsImmediately() = exercise {
        pending = true
        open()
        val stale = chat.prompt!!
        removed = true
        desk.refresh()
        active()
        assertNull(chat.prompt)
        assertNull(chat.session)
        chat.respond(stale, Answer.Cancel)
        assertEquals(0, count("respond"))
        removed = false
        desk.openPage(Page.FRIENDS)
        active()
        desk.openAgent(desk.people.list.rows.single())
        active()
        val agent = desk.agent!!
        assertTrue(agent.authorized)
        removed = true
        desk.refresh()
        active()
        assertFalse(agent.authorized)
        assertTrue(agent.log.rows.isEmpty())
        agent.edit("未发")
        agent.send()
        assertEquals(0, count("friendSend"))
        leave()
    }

    @Test fun interruptedWriteIsFlaggedForReconciliationAndNotRetriedOnResume() = exercise {
        open()
        val release = CountDownLatch(1)
        onSend = { release.await(4, TimeUnit.SECONDS) }
        chat.edit("仅一次")
        chat.send()
        until { count("send") == 1 }
        hub.pause()
        release.countDown()
        hub.resume()
        active()
        assertTrue(hub.seat.uncertain)
        assertFalse(chat.canSend)
        assertEquals("仅一次", chat.draft)
        assertEquals(1, count("send"))
        leave()
    }

    @Test fun onlyTheDisplayedMessageCanBecomeReadAndOneIntentHasOneFriendSend() = exercise {
        hub.resume()
        active()
        desk.openPage(Page.FRIENDS)
        active()
        desk.openAgent(desk.people.list.rows.single())
        active()
        val agent = desk.agent!!
        assertEquals(0, count("friendRead"))
        agent.viewed(400)
        assertEquals(0, count("friendRead"))
        agent.viewed(10)
        active()
        agent.viewed(10)
        assertEquals(1, count("friendRead"))
        agent.edit("请回答")
        agent.send()
        agent.send()
        active()
        assertEquals(1, count("friendSend"))
        assertEquals("", agent.draft)
        leave()
    }
}
