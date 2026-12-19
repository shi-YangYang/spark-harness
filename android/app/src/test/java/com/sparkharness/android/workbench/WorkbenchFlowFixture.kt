package com.sparkharness.android.workbench

import com.sparkharness.android.team.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

/** Drive the real foreground owner and encrypted Workbench over the isolated loopback fixture. */
internal class WorkbenchFlow(val relay: TestRelay, scope: CoroutineScope) {
    val pc = DesktopFixture(relay)
    val hub = Hub(relay.client, scope)
    val desk get() = checkNotNull(hub.desk)
    val chat get() = checkNotNull(desk.chat)
    val first get() = checkNotNull(desk.firstMessage)
    val target = Target("w", "s")
    @Volatile var online = listOf(pc.first)
    @Volatile private var catalog: String? = null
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
                action == "watch" -> """{"action":"error","code":"invalid_input"}""" // legacy desktop
                action == "overview" -> catalog ?: example(input)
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

    fun workspaces(vararg ids: String, default: String? = null) {
        val rows = ids.joinToString(",") { """{"id":"$it","name":"Studio"}""" }
        val selected = default?.let { ""","defaultWorkspaceId":"$it"""" }.orEmpty()
        catalog = """{"action":"overview","workspaces":[$rows],"models":[{"id":"m","name":"模型"}],"presets":[]$selected}"""
    }

    fun count(action: String) = pc.inputs.count { it["action"].asString == action }

    suspend fun until(timeout: Long = 5_000, check: () -> Boolean) {
        withTimeout(timeout) { while (!check()) delay(10) }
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

internal fun exercise(test: suspend WorkbenchFlow.() -> Unit) = runBlocking {
    withTimeout(18_000) {
        TestRelay().use { relay ->
            val flow = WorkbenchFlow(relay, this)
            try { flow.test() } finally { flow.hub.pause() }
        }
    }
}
