package com.sparkharness.android.team

import com.google.gson.JsonObject
import java.util.Base64
import java.util.UUID

/** Typed operations for one selected computer. No arbitrary URL, method or local path inputs. */
class Workbench internal constructor(private val link: MobileChannel) {
    val computerId get() = link.computerId

    internal suspend fun watch(cursor: String?, interest: Interest): Updates =
        link.call(action("watch").apply {
            input(!interest.background || interest.focus == null)
            if (interest.friends) {
                input(!interest.background && interest.focus == null)
                addProperty("friends", true)
            }
            putId("cursor", cursor)
            if (interest.background) addProperty("background", true)
            interest.focus?.let { target ->
                add("focus", json {
                    putId("workspaceId", target.workspaceId)
                    putId("sessionId", target.sessionId)
                })
            }
        }, false) { updates(cursor, interest) }

    /** Keep the selected registration and server clock current while connected. */
    suspend fun pulse() = link.pulse()

    suspend fun overview(): Overview = link.call(action("overview"), false) {
        Overview(
            workspaces = list("workspaces", 200) { item() },
            models = list("models", 200) { Model(id("id"), label("name"), optional("vision", ::flag) ?: false) },
            presets = list("presets", 100) { item() },
            defaultWorkspaceId = optional("defaultWorkspaceId", ::id),
            defaultModelId = optional("defaultModelId", ::id),
        )
    }

    suspend fun sessions(
        workspaceId: String,
        query: String? = null,
        archived: Boolean = false,
        offset: Int = 0,
        limit: Int = 30,
    ): Sessions = link.call(action("sessions", workspaceId).apply {
        page(offset, limit, query)
        addProperty("archived", archived)
    }, false) {
        Sessions(list("sessions") { session() }, count("total"))
    }

    // Negotiate each read option once per connection. Never retry a transport error or a write.
    private class ReadOption {
        private var supported: Boolean? = null

        suspend fun <T> read(load: suspend (Boolean) -> T): T {
            supported?.let { return load(it) }
            return try {
                load(true).also { supported = true }
            } catch (error: SparkException) {
                if (!error.rejectedByDesktop || error.problem != Problem.INVALID_INPUT) throw error
                supported = false
                load(false)
            }
        }
    }

    private val historyFailures = ReadOption()
    private val sendReceipts = ReadOption()
    private val questionDrafts = ReadOption()

    suspend fun history(
        target: Target,
        before: Long? = null,
        after: Long? = null,
        limit: Int = 30,
        sendReceipt: String? = null,
    ): History = historyFailures.read { officialFailures ->
        suspend fun load(receipt: String?) = link.call(action("history", target).apply {
            input(before == null || after == null)
            cursor("before", before)
            cursor("after", after)
            limit(limit)
            if (officialFailures) addProperty("officialFailures", true)
            if (receipt != null) addProperty("sendReceipt", receipt)
        }, false) {
            History(obj("session") { session(officialFailures) }, list("messages") { message() },
                flag("hasMore"), optional("sendReceipt", ::uuid))
        }
        if (sendReceipt == null) load(null)
        else sendReceipts.read { supported -> load(if (supported) sendReceipt else null) }
    }

    suspend fun create(workspaceId: String, modelId: String? = null, presetId: String? = null): Session =
        change(action("create", workspaceId).apply {
            putId("modelId", modelId)
            putId("presetId", presetId)
        })

    suspend fun selectModel(target: Target, modelId: String): Session =
        change(action("selectModel", target).apply { putId("modelId", modelId) })

    suspend fun send(
        target: Target,
        text: String,
        modelId: String? = null,
        attachmentId: String? = null,
        jpeg: ByteArray? = null,
        onRequest: ((String) -> Unit)? = null,
    ): Session = change(action("send", target).apply {
        input(attachmentId == null || jpeg == null)
        addProperty("text", checkedText(text))
        putId("modelId", modelId)
        putId("attachmentId", attachmentId)
        if (jpeg != null) {
            if (jpeg.size > MAX_JPEG_BYTES) fail(Problem.TOO_LARGE)
            input(jpeg.size >= 4 && jpeg[0] == 0xff.toByte() && jpeg[1] == 0xd8.toByte())
            add("image", json {
                addProperty("mediaType", "image/jpeg")
                addProperty("data", Base64.getEncoder().encodeToString(jpeg))
            })
        }
    }, onRequest)

    suspend fun stop(target: Target): Session = change(action("stop", target))

    suspend fun rename(target: Target, title: String): Session =
        change(action("rename", target).apply {
            input(title.isNotBlank() && title.length <= 160 && title.none(Char::isISOControl))
            addProperty("title", title)
        })

    suspend fun pin(target: Target, pinned: Boolean): Session =
        change(action("pin", target).apply { addProperty("pinned", pinned) })

    suspend fun archive(target: Target, archived: Boolean): Session =
        change(action("archive", target).apply { addProperty("archived", archived) })

    private suspend fun change(body: JsonObject, onRequest: ((String) -> Unit)? = null): Session =
        link.call(body, true, onRequest) { obj("session") { session() } }

    suspend fun files(
        workspaceId: String,
        directoryId: String? = null,
        query: String? = null,
        offset: Int = 0,
        limit: Int = 30,
    ): Files = link.call(action("files", workspaceId).apply {
        putId("directoryId", directoryId)
        page(offset, limit, query)
    }, false) {
        Files(
            id("workspaceId"),
            list("entries") { Entry(id("id"), label("name"), enum("kind"), text("path", 1, 384)) },
            count("total"),
            flag("incomplete"),
        )
    }

    suspend fun preview(workspaceId: String, fileId: String): Preview =
        link.call(action("preview", workspaceId).apply { putId("fileId", fileId) }, false) {
            Preview(
                id("workspaceId"), id("fileId"), text("path", 1, 384), long("bytes"),
                text("text", max = 12000), flag("truncated"), id("attachmentId"),
            )
        }

    suspend fun pending(target: Target): Pending = questionDrafts.read { draftKeys ->
        link.call(action("pending", target).apply {
            if (draftKeys) addProperty("draftKeys", true)
        }, false) {
            Pending(obj("session") { session() }, optional("prompt") { obj(it) { prompt(draftKeys) } })
        }
    }

    suspend fun respond(target: Target, prompt: Prompt, answer: Answer): Session =
        link.call(action("respond", target).apply {
            putId("promptId", prompt.id)
            add("answer", prompt.encode(answer))
        }, true) {
            id("promptId")
            obj("session") { session() }
        }

    private var supportsAccessRequests: Boolean? = null

    suspend fun friends(offset: Int = 0, limit: Int = 30, query: String? = null): Friends {
        supportsAccessRequests?.let { return readFriends(offset, limit, it, query) }
        return try {
            readFriends(offset, limit, true, query).also { supportsAccessRequests = true }
        } catch (error: SparkException) {
            // A rejected search says nothing about access requests. Negotiate them on the plain list.
            if (query != null || !error.rejectedFriendOption) throw error
            supportsAccessRequests = false
            readFriends(offset, limit, false, null)
        }
    }

    private suspend fun readFriends(offset: Int, limit: Int, accessRequests: Boolean, query: String?): Friends =
        link.call(action("friends").apply {
            page(offset, limit, query)
            if (accessRequests) addProperty("accessRequests", true)
        }, false) {
            Friends(list("friends") { friend(accessRequests) }, count("total"))
        }

    suspend fun friendAccessRequest(friend: Friend): Unit =
        link.call(action("friendAccessRequest").apply {
            if (supportsAccessRequests != true || friend.canAsk || friend.accessRequest != null) fail(Problem.DENIED)
            putId("friendId", friend.id)
            cursor("requestRevision", friend.requestRevision ?: fail(Problem.DENIED))
        }, true) {
            id("friendId")
            long("requestRevision")
            Unit
        }

    suspend fun friendHistory(friendId: String, before: Long? = null, limit: Int = 30): FriendHistory =
        link.call(action("friendHistory").apply {
            putId("friendId", friendId)
            cursor("before", before, min = 1)
            limit(limit)
        }, false) {
            FriendHistory(id("friendId"), list("messages") { friendMessage() }, flag("hasMore"))
        }

    suspend fun friendSend(
        friend: Friend,
        text: String,
        clientId: String = UUID.randomUUID().toString(),
    ): FriendReceipt = link.call(action("friendSend").apply {
        if (!friend.canAsk || friend.taskRevision == null) fail(Problem.DENIED)
        putId("friendId", friend.id)
        cursor("taskRevision", friend.taskRevision, min = 1)
        input(uuid.matches(clientId))
        addProperty("clientId", clientId)
        addProperty("text", checkedText(text, personal = false))
    }, true) {
        FriendReceipt(id("friendId"), uuid("clientId"), long("messageId", 1))
    }

    suspend fun friendRead(friendId: String, through: Long): Unit =
        link.call(action("friendRead").apply {
            putId("friendId", friendId)
            cursor("through", through, min = 1)
        }, true) {
            id("friendId")
            long("through", 1)
            Unit
        }

    suspend fun usage(
        channel: UsageChannel,
        days: Int,
        offset: Int = 0,
        limit: Int = 30,
    ): Usage = link.call(action("usage").apply {
        input(days in setOf(0, 1, 7, 30))
        addProperty("channel", channel.name.lowercase())
        addProperty("days", days)
        page(offset, limit)
    }, false) {
        Usage(
            enum("channel"), count("days"), obj("totals") { counters() },
            list("models") { ModelUsage(label("label"), counters()) }, count("total"), count("partial"),
        )
    }

    companion object {
        const val MAX_TEXT = 16_384
        const val MAX_JPEG_BYTES = 40 * 1024
    }
}

internal val SparkException.rejectedFriendOption
    get() = rejectedByDesktop && (problem == Problem.INVALID_INPUT || problem == Problem.UNSUPPORTED)

private fun action(name: String, workspaceId: String? = null) = json {
    addProperty("action", name)
    putId("workspaceId", workspaceId)
}

private fun action(name: String, target: Target) = action(name, target.workspaceId).apply {
    putId("sessionId", target.sessionId)
}

private fun JsonObject.limit(limit: Int) {
    input(limit in 1..50)
    addProperty("limit", limit)
}

private fun JsonObject.cursor(name: String, value: Long?, min: Long = 0) {
    if (value != null) {
        input(value in min..MAX_SAFE_INTEGER)
        addProperty(name, value)
    }
}

private fun JsonObject.page(offset: Int, limit: Int, query: String? = null) {
    input(offset >= 0)
    addProperty("offset", offset)
    limit(limit)
    if (query != null) {
        input(query.length <= 160)
        addProperty("query", query)
    }
}
