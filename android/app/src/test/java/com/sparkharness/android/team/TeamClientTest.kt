package com.sparkharness.android.team

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class TeamClientTest {
    private val target = Target("w", "s")
    private suspend fun TestRelay.signIn() {
        assertEquals("alice", client.login(" ALICE ", "synthetic-password").handle)
        assertEquals("Android", ledger.last { it.route == "login" }.platform)
        assertTrue(vault.value == token)
    }

    @Test fun allTypedDesktopActionsTravelOverTheEncryptedChannel() = runBlocking {
        TestRelay().use { relay ->
            val desktop = DesktopFixture(relay)
            relay.signIn()
            val link = relay.client.connect(desktop.first)
            relay.elapsed.addAndGet(20_000)
            link.pulse()
            assertTrue(link.overview().models.single().vision)
            assertTrue(link.sessions("w", query = "新").sessions.single().pinned)
            assertEquals(Outcome.COMPLETED, link.create("w", modelId = "m").outcome)
            assertEquals("s", link.selectModel(target, "m").id)
            assertTrue(link.history(target, before = 12).messages.single().partial)
            assertEquals("s", link.rename(target, "改名").id)
            link.pin(target, false)
            link.archive(target, false)
            val entry = link.files("w", query = "1").entries.single()
            val preview = link.preview("w", entry.id)
            link.send(target, "总结这篇文章", attachmentId = preview.attachmentId)
            assertEquals("a", desktop.inputs.last()["attachmentId"].asString)
            val prompt = link.pending(target).prompt!!
            link.respond(target, prompt, Answer.Questions(listOf(Choice(listOf(0), "补充"))))
            assertEquals("question", desktop.inputs.last().getAsJsonObject("answer")["kind"].asString)
            link.stop(target)
            val friend = link.friends().friends.single()
            assertEquals(9L, link.friendHistory(friend.id).messages.single().replyTo)
            link.friendRead(friend.id, 10L)
            assertEquals(11L, link.friendSend(friend, "问题").messageId)
            assertEquals(3L, desktop.inputs.last()["taskRevision"].asLong)
            assertEquals(14L, link.usage(UsageChannel.PEER, 7).totals.totalTokens)
            assertEquals(19, desktop.inputs.map { it["action"].asString }.toSet().size)
            val calls = relay.ledger.filter { it.route == "mobile/call" }
            assertEquals(19, calls.size)
            assertTrue(calls.all {
                it.body.keySet() == setOf("computerId", "channelId", "requestId", "expiresAt", "iv", "data")
            })
            assertFalse(calls.any { it.body.toString().contains("总结这篇文章") || it.body.toString().contains(relay.token) })
            assertTrue(relay.client.logout())
            assertNull(relay.vault.value)
            assertEquals(listOf("mobile/disconnect", "logout"), relay.ledger.takeLast(2).map { it.route })
        }
    }

    private fun historyPage(reason: String? = null, outcome: String = "failed", running: Boolean = false): String {
        val extra = reason?.let { ""","officialFailure":"$it"""" }.orEmpty()
        val session = """{"id":"s","title":"问题","updatedAt":1,"running":$running,"outcome":"$outcome"$extra}"""
        return """{"action":"history","session":$session,"messages":[],"hasMore":false}"""
    }

    @Test fun onlyAnEncryptedFormatRejectionDowngradesHistoryOncePerLink() = runBlocking {
        TestRelay().use { relay ->
            val desktop = DesktopFixture(relay)
            relay.signIn()
            val link = relay.client.connect(desktop.first)
            relay.reply = { if (it.route == "mobile/call") Reply("{}", 400) else desktop.route(it) }
            expectProblem(Problem.INVALID_INPUT) { link.history(target) }
            assertEquals(1, relay.ledger.count { it.route == "mobile/call" })
            relay.reply = desktop::route
            desktop.answer = { """{"action":"error","code":"denied"}""" }
            expectProblem(Problem.DENIED) { link.history(target) }
            desktop.answer = {
                if (it.has("officialFailures")) """{"action":"error","code":"invalid_input"}""" else historyPage()
            }
            link.history(target, after = 8, limit = 2)
            link.history(target, before = 5)
            assertEquals(listOf(true, true, false, false), desktop.inputs.map { it.has("officialFailures") })
            assertEquals(desktop.inputs[1].deepCopy().apply { remove("officialFailures") }, desktop.inputs[2])
            desktop.answer = { historyPage("balance") }
            expectProblem(Problem.PROTOCOL) { link.history(target) }
            val next = relay.client.connect(desktop.second)
            val failure = next.history(target).session.officialFailure
            assertEquals(OfficialFailure.BALANCE, failure)
            assertEquals("spark订阅额度不足，请联系管理员", failure?.hint)
            assertTrue(desktop.inputs.last()["officialFailures"].asBoolean)
        }
    }

    @Test fun onlyFailedIdleHistoryAcceptsAnOfficialReasonAndNeverRetriesInvalidReplies() = runBlocking {
        TestRelay().use { relay ->
            val desktop = DesktopFixture(relay)
            relay.signIn()
            val link = relay.client.connect(desktop.first)
            for (bad in listOf(historyPage("unknown"), historyPage("balance", "stopped"), historyPage("missing", running = true))) {
                desktop.answer = { bad }
                expectProblem(Problem.PROTOCOL) { link.history(target) }
            }
            assertEquals("本次请求因登录失效中断，请重新提问", OfficialFailure.LOGIN.hint)
            for (reason in OfficialFailure.entries) {
                desktop.answer = { historyPage(reason.name.lowercase()) }
                assertEquals(reason, link.history(target).session.officialFailure)
            }
            desktop.answer = { historyPage() }
            assertNull(link.history(target).session.officialFailure)
            desktop.answer = { """{"action":"error","code":"invalid_input"}""" }
            expectProblem(Problem.INVALID_INPUT) { link.history(target) }
            assertEquals(5 + OfficialFailure.entries.size, desktop.inputs.size)
            assertTrue(desktop.inputs.all { it["officialFailures"].asBoolean })
        }
    }

    @Test fun pendingDraftKeysFallBackOnlyForAnEncryptedFormatRejectionAndNeverOnApprovals() = runBlocking {
        TestRelay().use { relay ->
            val desktop = DesktopFixture(relay)
            val normal = desktop.answer
            relay.signIn()
            val link = relay.client.connect(desktop.first)
            desktop.answer = { """{"action":"error","code":"busy"}""" }
            expectProblem(Problem.BUSY) { link.pending(target) }
            desktop.answer = {
                if (it.has("draftKeys")) """{"action":"error","code":"invalid_input"}""" else normal(it)
            }
            repeat(2) { assertNull(link.pending(target).prompt!!.draftKey) }
            assertEquals(listOf(true, true, false, false), desktop.inputs.map { it.has("draftKeys") })
            assertEquals(desktop.inputs[1].deepCopy().apply { remove("draftKeys") }, desktop.inputs[2])
            desktop.answer = { input ->
                parse(normal(input).toByteArray()).apply {
                    getAsJsonObject("prompt").addProperty("draftKey", opaque())
                }.toString()
            }
            expectProblem(Problem.PROTOCOL) { link.pending(target) }
            val next = relay.client.connect(desktop.second)
            assertTrue(next.pending(target).prompt!!.draftKey != null)
            desktop.answer = {
                """{"action":"pending","session":{"id":"s","title":"问题","updatedAt":1,"running":true},
                    "prompt":{"id":"p","draftKey":"${opaque()}","card":{"kind":"approval","tool":"read","reason":"读取"}}}"""
            }
            expectProblem(Problem.PROTOCOL) { next.pending(target) }
            assertEquals(7, desktop.inputs.size)
        }
    }

    @Test fun onlyAnExplicitLegacyDesktopRejectionDowngradesFriendReadsForThatLink() = runBlocking {
        TestRelay().use { relay ->
            val desktop = DesktopFixture(relay)
            val original = desktop.answer
            relay.signIn()
            val link = relay.client.connect(desktop.first)
            relay.reply = { if (it.route == "mobile/call") Reply("{}", 400) else desktop.route(it) }
            expectProblem(Problem.INVALID_INPUT) { link.friends() }
            assertEquals(1, relay.ledger.count { it.route == "mobile/call" })
            relay.reply = desktop::route
            desktop.answer = { """{"action":"error","code":"denied"}""" }
            expectProblem(Problem.DENIED) { link.friends() }
            desktop.answer = {
                if (it.has("accessRequests")) """{"action":"error","code":"invalid_input"}""" else original(it)
            }
            assertTrue(link.friends().friends.single().canAsk)
            link.friends(30)
            assertEquals(listOf(true, true, false, false), desktop.inputs.map { it.has("accessRequests") })
            assertEquals(30, desktop.inputs.last()["offset"].asInt)
            val next = relay.client.connect(desktop.second)
            desktop.answer = original
            next.friends()
            assertTrue(desktop.inputs.last()["accessRequests"].asBoolean)
        }
    }

    @Test fun accessRequestOnlyAcceptsOutgoingStateAndAnExactReceiptWithoutWriteFallback() = runBlocking {
        TestRelay().use { relay ->
            val desktop = DesktopFixture(relay)
            relay.signIn()
            val link = relay.client.connect(desktop.first)
            fun row(extra: String) =
                """{"action":"friends","friends":[{"id":"friend","name":"好友","handle":"alex","canAsk":false,"unread":0,$extra}],"total":1}"""
            for (invalid in listOf(
                """"requestRevision":0,"accessRequest":"pending"""", """"accessRequest":"approved"""",
                """"requestRevision":0,"taskRevision":2""", """"accessRequest":"pending","incoming":"id"""",
            )) {
                desktop.answer = { row(invalid) }
                expectProblem(Problem.PROTOCOL) { link.friends() }
            }
            desktop.answer = { row(""""requestRevision":0""") }
            val friend = link.friends().friends.single()
            assertEquals(0L, friend.requestRevision)
            expectProblem(Problem.DENIED) { link.friendSend(friend, "未允许") }
            desktop.answer = { """{"action":"error","code":"unsupported"}""" }
            expectProblem(Problem.UNSUPPORTED) { link.friendAccessRequest(friend) }
            assertEquals(1, desktop.inputs.count { it["action"].asString == "friendAccessRequest" })
            desktop.answer = { it.deepCopy().apply { addProperty("requestRevision", 1) }.toString() }
            assertTrue(expectProblem(Problem.PROTOCOL) { link.friendAccessRequest(friend) }.mayHaveCommitted)
            assertEquals(2, desktop.inputs.count { it["action"].asString == "friendAccessRequest" })
        }
    }

    @Test fun multipleComputersArePinnedByIdAndLateRepliesCannotCrossALogin() = runBlocking {
        TestRelay().use { relay ->
            val desktop = DesktopFixture(relay)
            relay.signIn()
            val computers = relay.client.computers()
            assertEquals(computers.first().name, computers.last().name)
            val first = relay.client.connect(computers.first().id)
            val waiting = CompletableDeferred<Unit>()
            val release = CountDownLatch(1)
            desktop.answer = {
                waiting.complete(Unit)
                release.await(5, TimeUnit.SECONDS)
                """{"action":"error","code":"busy"}"""
            }
            val stale = async { expectProblem(Problem.DISCONNECTED) { first.overview() } }
            withTimeout(5_000) { waiting.await() }
            val second = relay.client.connect(computers.last().id)
            release.countDown()
            withTimeout(5_000) { stale.await() }
            assertNotEquals(first.computerId, second.computerId)
            expectProblem(Problem.DISCONNECTED) { first.send(target, "不发送") }
            val keys = relay.ledger.filter { it.route == "mobile/connect" }.map { it.body["publicKey"] }
            assertEquals(2, keys.distinct().size)
            assertEquals(1, relay.ledger.count { it.route == "mobile/call" })
            relay.reply = { Reply("""{"code":"unauthenticated","message":"hidden"}""", 401) }
            expectProblem(Problem.SIGNED_OUT) { second.pulse() }
            assertNull(relay.vault.value)
            expectProblem(Problem.SIGNED_OUT) { relay.client.computers() }
            relay.reply = desktop::route
            relay.signIn()
            expectProblem(Problem.SIGNED_OUT) { second.overview() }
            assertEquals(2, relay.client.computers().size)
        }
    }

    @Test fun idlePollUsesAFreshSocketWithoutReplacingTheDesktopChannel() = runBlocking {
        TestRelay().use { relay ->
            val desktop = DesktopFixture(relay)
            relay.signIn()
            val link = relay.client.connect(desktop.first)
            link.sessions("w")
            // Match the session list poll. The fixture itself leaves the HTTP/1.1 socket open.
            delay(6_000)
            link.sessions("w")
            link.create("w")
            val calls = relay.ledger.filter { it.route == "mobile/call" }
            assertEquals(listOf("sessions", "sessions", "create"), desktop.inputs.map { it["action"].asString })
            assertEquals(1, calls.map { it.body["channelId"] }.distinct().size)
            assertNotEquals(calls[0].peerPort, calls[1].peerPort)
            assertEquals(calls[1].peerPort, calls[2].peerPort)
        }
    }

    @Test fun serverErrorsOversizeBodiesAndAmbiguousWritesNeverReplay() = runBlocking {
        TestRelay().use { relay ->
            val desktop = DesktopFixture(relay)
            relay.signIn()
            val link = relay.client.connect(desktop.first)
            expectProblem(Problem.INVALID_INPUT) { link.history(target, 1, 2) }
            expectProblem(Problem.INVALID_INPUT) { link.preview("w", "../file") }
            expectProblem(Problem.INVALID_INPUT) { link.send(target, "问题", attachmentId = "a", jpeg = ByteArray(10)) }
            expectProblem(Problem.TOO_LARGE) { link.send(target, "图", jpeg = ByteArray(41000)) }
            assertTrue(desktop.inputs.isEmpty())

            desktop.answer = { """{"action":"error","code":"denied"}""" }
            assertFalse(expectProblem(Problem.DENIED) { link.send(target, "问题") }.mayHaveCommitted)
            desktop.answer = { relay.elapsed.addAndGet(12_000); """{"action":"error","code":"busy"}""" }
            assertTrue(expectProblem(Problem.TIMEOUT) { link.send(target, "可能已提交") }.mayHaveCommitted)
            relay.reply = {
                if (it.route == "mobile/call") Reply("{}", 503, mapOf("Retry-After" to "0")) else relay.default(it)
            }
            assertTrue(expectProblem(Problem.NETWORK) { link.send(target, "不重发") }.mayHaveCommitted)
            assertEquals(3, relay.ledger.count { it.route == "mobile/call" })
            assertEquals(1, relay.ledger.count { it.route == "mobile/cancel" })
            relay.reply = { Reply(" ".repeat(128 * 1024 + 1)) }
            expectProblem(Problem.PROTOCOL) { relay.client.computers() }
            relay.reply = { Reply("{}", 307, mapOf("Location" to "/v1/session")) }
            expectProblem(Problem.PROTOCOL) { relay.client.computers() }
            relay.reply = { Reply("{}", 404) }
            expectProblem(Problem.UPGRADE) { relay.client.computers() }
            relay.reply = { Reply("{}", 429) }
            expectProblem(Problem.RATE_LIMIT) { relay.client.computers() }
            assertFalse(relay.client.logout())
            assertNull(relay.vault.value)
        }
    }

    @Test fun callerCancellationSendsOnlyTheCorrelationHeaderAndLeavesTheChannelUsable() = runBlocking {
        TestRelay().use { relay ->
            val desktop = DesktopFixture(relay)
            relay.vault.value = relay.token
            assertEquals("alice", relay.client.restore()?.handle)
            val link = relay.client.connect(desktop.first)
            val received = CompletableDeferred<Unit>()
            val release = CountDownLatch(1)
            desktop.answer = {
                received.complete(Unit)
                release.await(5, TimeUnit.SECONDS)
                """{"action":"error","code":"busy"}"""
            }
            val call = async { link.overview() }
            withTimeout(5_000) {
                received.await()
                call.cancelAndJoin()
            }
            release.countDown()
            val cancel = relay.ledger.single { it.route == "mobile/cancel" }.body
            assertEquals(setOf("computerId", "channelId", "requestId", "expiresAt"), cancel.keySet())
            val original = relay.ledger.single { it.route == "mobile/call" }.body
            for (key in cancel.keySet()) assertEquals(original[key], cancel[key])
            assertEquals(desktop.first, cancel["computerId"].asString)
            link.pulse()
            assertTrue(relay.client.disconnect())
        }
    }
}
