package com.sparkharness.android.workbench

import com.sparkharness.android.team.*
import com.sparkharness.android.team.Target
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Test

class MobileEventsTest {
    private class Notices : NotificationPort {
        var allowed = true
        var starting = true
        var starts = 0
        var stops = 0
        val posted = mutableListOf<Alert>()
        val visible = mutableMapOf<Int, String>()
        override fun permitted() = allowed
        override fun start(run: String): Boolean { starts++; return starting }
        override fun stop() { stops++ }
        override fun show(id: Int, token: String, alert: Alert): Boolean {
            visible[id] = token
            posted += alert
            return true
        }
        override fun dismiss(id: Int) { visible.remove(id) }
    }

    private val user = ReminderOwner("alice", "pc")
    private val task = Target("w", "s")

    @Test fun noticesAreOptInBoundedSingleUseAndBoundToOwnerAndComputer() {
        val port = Notices()
        var now = 1L
        val reminders = TaskReminders(port, { now }) {}
        fun receive(cursor: String, kind: Change, target: Target = task) =
            reminders.update(Updates(cursor, listOf(MobileEvent(target, kind)), reset = false, deferred = false))
        receive("a", Change.QUESTION)
        reminders.enable(user, false)
        assertTrue(reminders.needsPermission)
        assertEquals(0, port.starts)
        port.starting = false
        reminders.enable(user, true)
        assertFalse(reminders.enabled)
        port.starting = true
        reminders.enable(user, true)
        reminders.enable(user, true)
        assertEquals(2, port.starts)
        receive("a", Change.QUESTION)
        val first = port.visible.values.single()
        receive("a", Change.QUESTION)
        assertEquals(listOf(Alert.QUESTION), port.posted)
        receive("b", Change.SETTLED)
        assertNull(reminders.consume(user, first))
        receive("c", Change.APPROVAL)
        receive("d", Change.COMPLETED)
        val complete = port.visible.values.single()
        assertEquals(task, reminders.consume(user, complete))
        assertNull(reminders.consume(user, complete))
        receive("e", Change.INTERRUPTED)
        assertEquals(Alert.entries.toSet(), port.posted.toSet())
        now += NOTICE_LIFETIME
        assertNull(reminders.consume(user, port.visible.values.single()))
        repeat(20) { receive("more$it", Change.COMPLETED, Target("w", "s$it")) }
        assertEquals(8, port.visible.size)
        val stale = port.visible.values.first()
        assertNull(reminders.consume(user.copy(computer = "other"), stale))
        assertTrue(port.visible.isEmpty())
        assertFalse(reminders.enabled)
        reminders.enable(user, true)
        receive("f", Change.QUESTION)
        assertNull(reminders.consume(user.copy(account = "bob"), port.visible.values.single()))
        assertFalse(reminders.enabled)
    }

    @Test fun noEventPayloadStaleCursorOrUnfocusedOutputCanReachTheUi() {
        val item = """"sessionId":"s","workspaceId":"w""""
        fun read(body: String, interest: Interest, prior: String? = "a") =
            parse("""{"cursor":"b","reset":false,"events":[{$item,$body}]}""".toByteArray())
                .read { updates(prior, interest) }

        val background = Interest(background = true)
        assertEquals(Change.APPROVAL, read(""""kind":"approval"""", background).events.single().kind)
        val output = """"kind":"output""""
        assertEquals(task, read(output, Interest(task)).events.single().target)
        fun invalid(block: () -> Unit) {
            val failure = assertThrows(SparkException::class.java) { block() }
            assertEquals(Problem.PROTOCOL, failure.problem)
        }
        invalid { read(output, Interest()) }
        invalid { read(output, background) }
        invalid { read(""""kind":"changed"""", background) }
        invalid { read(""""kind":"question","text":"question"""", background) }
        invalid { read(""""kind":"completed"""", background, null) }
        invalid { read(""""kind":"completed"""", background, "b") }
    }

    @Test fun onlyANegotiatedAdvancingBatchCanInvalidateFriends() {
        fun read(extra: String, interest: Interest = Interest(friends = true), prior: String? = "a") =
            parse("""{"cursor":"b","reset":false,"events":[]$extra}""".toByteArray())
                .read { updates(prior, interest) }

        val changed = ""","friendsChanged":true"""
        assertTrue(read(changed).friendsChanged)
        assertFalse(read(""","friendsChanged":false""").friendsChanged)
        fun invalid(block: () -> Unit) {
            assertEquals(Problem.PROTOCOL, assertThrows(SparkException::class.java) { block() }.problem)
        }
        invalid { read("") }
        invalid { read(changed, Interest()) }
        invalid { read(changed, Interest(background = true)) }
        invalid { read(changed, prior = null) }
        invalid { read(changed, prior = "b") }
        invalid { read(changed + ""","friendId":"friend"""") }
        invalid { read(changed + ""","deferred":true""") }
    }

    @Test fun aLegacyWatchKeepsItsCursorAndPollsFriendsAfterJustOneRejection() = exercise {
        val route = relay.reply
        relay.reply = { request -> synchronized(pc) { route(request) } }
        val normal = pc.answer
        pc.answer = { input ->
            when {
                input["action"].asString != "watch" -> normal(input)
                input.has("friends") -> """{"action":"error","code":"invalid_input"}"""
                else -> """{"action":"watch","cursor":"a","events":[],"reset":false}"""
            }
        }
        hub.resume()
        active()
        desk.openPage(Page.FRIENDS)
        active()
        until { pc.inputs.any { it.has("friends") } }
        desk.openAgent(desk.people.list.rows.single())
        active()
        val reads = count("friends")
        until { desk.work == null && count("friends") > reads }
        assertEquals("@friend", pc.inputs.last { it["action"].asString == "friends" }["query"].asString)
        assertTrue(desk.eventDriven)
        assertEquals(1, count("friendHistory"))
        desk.openPage(Page.SESSIONS)
        active()
        desk.openPage(Page.FRIENDS)
        active()
        val watches = count("watch")
        until { count("watch") > watches }
        assertEquals(1, pc.inputs.count { it.has("friends") })
        assertTrue(pc.inputs.filter { it["action"].asString == "watch" }.drop(1).all { it["cursor"].asString == "a" })
        assertEquals(1, relay.ledger.count { it.route == "mobile/connect" })
        leave()
    }

    @Test fun aBusyWatchAndAReadFailureRecoverWithoutLosingSearchOrRepeatingAWrite() = exercise {
        val route = relay.reply
        relay.reply = { request -> synchronized(pc) { route(request) } }
        val normal = pc.answer
        val revision = AtomicInteger()
        val busyWatch = AtomicBoolean(true)
        val busyHistory = AtomicBoolean(true)
        pc.answer = { input ->
            val next = revision.get()
            val action = input["action"].asString
            when {
                action == "watch" && input.has("friends") && busyWatch.getAndSet(false) ->
                    """{"action":"error","code":"busy"}"""
                action == "watch" -> {
                    val prior = input["cursor"]?.asInt ?: 0
                    val flag = if (input.has("friends")) ""","friendsChanged":${prior != next}""" else ""
                    """{"action":"watch","cursor":"$next","events":[],"reset":false$flag}"""
                }
                action == "friends" && next == 1 -> normal(input).replace("联系人", "新联系人")
                action == "friends" && next == 2 -> normal(input)
                    .replace(""""canAsk":true,"taskRevision":3""", """"canAsk":false,"requestRevision":4""")
                    .replace(""""id":10""", """"id":12""")
                action == "friendHistory" && next == 2 ->
                    if (busyHistory.getAndSet(false)) """{"action":"error","code":"busy"}"""
                    else normal(input).replace(""""id":10""", """"id":12""")
                else -> normal(input)
            }
        }
        hub.resume()
        active()
        assertTrue(pc.inputs.none { it.has("friends") })
        desk.openPage(Page.FRIENDS)
        active()
        desk.people.search("联系人")
        active()
        revision.set(1)
        until { desk.work == null && desk.people.list.rows.single().name == "新联系人" }
        assertEquals("联系人", pc.inputs.last { it["action"].asString == "friends" }["query"].asString)
        desk.openAgent(desk.people.list.rows.single())
        active()
        val agent = checkNotNull(desk.agent)
        agent.edit("下一条草稿")
        val release = CompletableDeferred<Unit>()
        desk.write {
            friendSend(checkNotNull(agent.friend), "明天开会吗")
            release.await()
        }
        until { count("friendSend") == 1 }
        revision.set(2)
        until { pc.inputs.any { it["cursor"]?.asString == "2" } }
        assertEquals(Work.WRITE, desk.work)
        release.complete(Unit)
        active()
        assertEquals(Problem.BUSY.hint, desk.error)
        assertFalse(agent.canSend)
        until { desk.work == null && agent.log.loadedTail == 12L }
        assertNull(desk.error)
        assertEquals("下一条草稿", agent.draft)
        assertEquals(1, count("friendSend"))
        assertEquals(0, count("friendAccessRequest") + count("friendRead"))
        assertEquals(1, relay.ledger.count { it.route == "mobile/connect" })
        leave()
    }

    /** Reuse the encrypted loopback transport, not a substitute UI or a mock Hub. */
    @Test fun focusFiltersReadsAndOnlyExplicitRemindersCanKeepTheBackgroundLink() {
        runBlocking {
            withTimeout(16_000) {
                TestRelay().use { relay ->
                    val pc = DesktopFixture(relay)
                    val port = Notices()
                    val hub = Hub(relay.client, this, port)
                    relay.vault.value = relay.token
                    relay.reply = { request ->
                        if (request.route == "mobile/computers") {
                            Reply("""{"computers":[{"id":"${pc.first}","name":"桌面"}]}""")
                        } else synchronized(pc) { pc.route(request) }
                    }
                    val changes = CopyOnWriteArrayList<String>()
                    val legacy = pc.answer
                    pc.answer = { input ->
                        val action = input["action"].asString
                        when (action) {
                            "watch" -> {
                                val prior = input["cursor"]?.asString?.toInt() ?: changes.size
                                val event = changes.getOrNull(prior)
                                val next = if (event == null) prior else prior + 1
                                val flag = if (input.has("friends")) ""","friendsChanged":${event != null}""" else ""
                                """{"action":"watch","cursor":"$next","events":[${event.orEmpty()}],"reset":false$flag}"""
                            }
                            "overview" -> """{"action":"overview","workspaces":[{"id":"w","name":"甲"},{"id":"z","name":"乙"}],
                                "models":[{"id":"m","name":"模型"}],"presets":[],"defaultWorkspaceId":"w"}"""
                            "history", "pending" -> {
                                val id = input["sessionId"].asString
                                val row = """{"id":"$id","title":"会话","updatedAt":1,"running":false,"modelId":"m"}"""
                                val messages = if (input.has("after")) "" else """{"index":4,"role":"user","text":"问题"}"""
                                val body = if (action == "history") ""","messages":[$messages],"hasMore":false""" else ""
                                """{"action":"$action","session":$row$body}"""
                            }
                            else -> legacy(input)
                        }
                    }
                    fun count(action: String) = pc.inputs.count { it["action"].asString == action }
                    fun idle() = hub.desk != null && hub.desk?.work == null
                    suspend fun until(ready: () -> Boolean) = withTimeout(4_000) { while (!ready()) delay(10) }
                    try {
                        hub.resume()
                        until { idle() }
                        val desk = checkNotNull(hub.desk)
                        assertTrue(desk.eventDriven)
                        desk.openChat("s")
                        until { idle() && pc.inputs.any { it.has("focus") } }
                        desk.chat!!.edit("草稿")
                        hub.enableReminders(true)
                        changes += """{"workspaceId":"z","sessionId":"other","kind":"changed"}"""
                        until { pc.inputs.any { it["cursor"]?.asString == "1" } }
                        assertEquals(1, count("history"))
                        changes += """{"workspaceId":"w","sessionId":"s","kind":"output"}"""
                        until { idle() && count("history") == 2 }
                        assertEquals(1, count("pending"))
                        assertTrue(pc.inputs.any { it["after"]?.asInt == 4 })
                        changes += """{"workspaceId":"w","sessionId":"s","kind":"completed"}"""
                        until { idle() && count("pending") == 2 }
                        assertTrue(port.posted.isEmpty())
                        desk.openPage(Page.FRIENDS)
                        until { idle() && pc.inputs.any { it.has("friends") } }
                        changes += ""
                        until { idle() && count("friends") == 2 }
                        assertTrue(port.posted.isEmpty())
                        changes += """{"workspaceId":"z","sessionId":"other","kind":"question"}"""
                        until { idle() && count("friends") == 3 && port.posted.size == 1 }
                        assertEquals(Alert.QUESTION, port.posted.single())
                        hub.pause()
                        until { pc.inputs.any { it["background"]?.asBoolean == true } }
                        val start = pc.inputs.size
                        changes += """{"workspaceId":"z","sessionId":"other","kind":"approval"}"""
                        until { port.posted.size == 2 }
                        assertEquals(Alert.APPROVAL, port.posted.last())
                        assertNull(hub.desk)
                        hub.openNotice(port.visible.values.single())
                        assertTrue(pc.inputs.drop(start).all {
                            it["action"].asString == "watch" && it["background"].asBoolean && !it.has("focus") && !it.has("friends")
                        })
                        hub.resume()
                        until { idle() }
                        assertEquals(Target("z", "other"), hub.desk?.chat?.target)
                        assertEquals("草稿", hub.seat.drafts[task])
                        assertEquals(1, relay.ledger.count { it.route == "mobile/connect" })
                        assertEquals(0, count("respond") + count("send"))
                        hub.pause()
                        port.allowed = false
                        until { !hub.reminders.enabled && relay.ledger.any { it.route == "mobile/disconnect" } }
                        assertTrue(hub.reminders.needsPermission)
                        assertEquals(1, port.stops)
                    } finally {
                        hub.reminders.disable()
                        hub.pause()
                        hub.logout()
                        until { hub.auth == Auth.SIGNED_OUT }
                    }
                }
            }
        }
    }
}
