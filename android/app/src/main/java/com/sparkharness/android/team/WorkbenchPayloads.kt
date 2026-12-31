package com.sparkharness.android.team

import com.google.gson.JsonArray

private val desktopOnly = Regex("dsh-(session|plugin):", RegexOption.IGNORE_CASE)
internal fun checkedText(value: String, personal: Boolean = true, max: Int = Workbench.MAX_TEXT): String {
    if (value.length > max) fail(Problem.TOO_LARGE)
    input(value.isNotBlank() && '\u0000' !in value && Charsets.UTF_8.newEncoder().canEncode(value))
    input(!personal || !desktopOnly.containsMatchIn(value))
    return value
}

internal fun Wire.item() = Item(id("id"), label("name"))

internal fun Wire.session(officialFailures: Boolean = false): Session {
    val running = flag("running")
    val outcome = optional("outcome") { enum<Outcome>(it) }
    val failed = officialFailures && !running && outcome == Outcome.FAILED
    return Session(
        id("id"), label("title"), long("updatedAt"), running, optional("modelId", ::id),
        optional("pinned", ::flag) ?: false, optional("archived", ::flag) ?: false, outcome,
        if (failed) optional("officialFailure") { enum<OfficialFailure>(it) } else null,
    )
}

internal fun Wire.message() = Message(
    long("index"), enum("role"), text("text"),
    optional("partial", ::flag) ?: false, optional("truncated", ::flag) ?: false,
)

internal fun Wire.friendMessage() = FriendMessage(
    long("id", 1), enum("kind"), flag("mine"), long("createdAt", 1),
    text("text", max = 16_384), optional("replyTo") { long(it, 1) }, optional("truncated", ::flag) ?: false,
)

internal fun Wire.friend(accessRequests: Boolean): Friend {
    val revision = optional("taskRevision") { long(it, 1) }
    val canAsk = flag("canAsk")
    // Leave any unnegotiated or conflicting fields for Wire.finish to reject.
    val restricted = accessRequests && !canAsk && revision == null
    val state = if (restricted) optional("accessRequest") { enum<AccessRequest>(it) } else null
    return Friend(
        id("id"), label("name"), handle(), count("unread"), canAsk && revision != null,
        revision, optional("last") { obj(it) { friendMessage() } },
        requestRevision = if (restricted && state == null) optional("requestRevision") { long(it) } else null,
        accessRequest = state,
    )
}

internal fun Wire.counters() = Counters(
    long("requests"), long("uncachedInputTokens"), long("outputTokens"),
    long("cacheReadTokens"), long("cacheWriteTokens"),
)

internal fun Wire.prompt(draftKeys: Boolean) = Prompt(id("id"), obj("card") {
    when (text("kind")) {
        "desktop" -> PromptCard.Desktop
        "approval" -> PromptCard.Approval(enum("tool"), text("reason", 1, 400))
        "question" -> PromptCard.Questions(
            list("questions", 8) {
                Question(
                    text("question", 1, 1024),
                    optional("header") { text(it, 1, 160) },
                    optional("detail") { text(it, max = 2048) },
                    list("options", 16) {
                        Option(text("label", 1, 160), optional("description") { text(it, max = 512) })
                    },
                    flag("multi"),
                )
            }.also { protocol(it.isNotEmpty()) },
            flag("cancellable"),
            flag("continued"),
        )
        else -> fail(Problem.PROTOCOL)
    }
}, if (draftKeys) optional("draftKey", ::opaque) else null).also {
    if (it.draftKey != null) protocol(it.draftKey != it.id && it.card is PromptCard.Questions && !it.card.continued)
}

internal fun Prompt.encode(answer: Answer) = json {
    when (val card = card) {
        PromptCard.Desktop -> fail(Problem.DENIED)
        is PromptCard.Approval -> {
            if (answer !is Answer.Approval) fail(Problem.INVALID_INPUT)
            addProperty("kind", "approval")
            addProperty("decision", if (answer.allowOnce) "allowed-once" else "rejected")
        }
        is PromptCard.Questions -> {
            if (card.continued) fail(Problem.DENIED)
            when (answer) {
                Answer.Cancel -> {
                    if (!card.cancellable) fail(Problem.DENIED)
                    addProperty("kind", "cancel")
                }
                is Answer.Questions -> {
                    input(card.questions.size == answer.answers.size)
                    addProperty("kind", "question")
                    val choices = JsonArray()
                    card.questions.forEachIndexed { index, question ->
                        val choice = answer.answers[index]
                        val indices = choice.selected
                        input(indices.distinct().size == indices.size && indices.all { it in question.options.indices })
                        val custom = choice.custom?.trim()?.let { checkedText(it, max = 2048) }
                        val count = indices.size + if (custom == null) 0 else 1
                        input(count >= 1 && (question.multi || count == 1))
                        choices.add(json {
                            add("selected", JsonArray().apply { indices.forEach { add(it) } })
                            if (custom != null) addProperty("custom", custom)
                        })
                    }
                    add("answers", choices)
                }
                else -> fail(Problem.INVALID_INPUT)
            }
        }
    }
}
