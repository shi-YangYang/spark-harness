package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.Answer
import com.sparkharness.android.team.Choice
import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.Prompt
import com.sparkharness.android.team.PromptCard
import com.sparkharness.android.team.Session
import com.sparkharness.android.team.SparkException

internal class Chat(
    desk: Desktop,
    address: Recipient.Existing,
    initial: Attachment?,
    created: Session? = null,
) : MessageEditor(desk, address, initial) {
    val target = address.target
    val log = Transcript()
    var session by mutableStateOf(created)
        private set
    var prompt by mutableStateOf<Prompt?>(null)
        private set
    var promptLive by mutableStateOf(false)
        private set
    var answers by mutableStateOf<QuestionForm?>(null)
        private set
    private var answeredId: String? = null
    private var checkedModelId: String? = null
    override val model get() = desk.overview.models.find { it.id == session?.modelId }
    override val editable get() = active && session?.archived == false
    val idle get() = editable && session?.running == false && prompt == null
    val canSend get() = idle && promptLive && validMessage

    suspend fun load(earlier: Boolean, onlyOutput: Boolean, catalogFresh: Boolean) {
        val page = try {
            if (earlier) desk.api.history(target, before = log.oldest)
            else desk.api.history(target, after = log.newest)
        } catch (error: SparkException) {
            promptLive = false
            if (error.problem == Problem.DENIED || error.problem == Problem.NOT_FOUND) {
                show(null)
                session = null
                clearAttachment()
                log.clear()
            }
            throw error
        }
        log.accept(page, earlier)
        session = page.session
        if (page.session.archived) {
            show(null)
            clearAttachment()
            return
        }
        if (!onlyOutput || !promptLive || prompt != null) loadPending()
        if (earlier) return

        // Check the final selection once, even if the computer no longer offers it.
        val id = session?.modelId
        if (id != null && id != checkedModelId && !catalogFresh && model == null) desk.refreshChatModels()
        checkedModelId = id
    }

    private suspend fun loadPending() {
        try {
            val pending = desk.api.pending(target)
            // Pending's summary has no outcome; history is authoritative for the completed turn.
            if (pending.session.running) session = pending.session
            show(pending.prompt?.takeUnless { it.id == answeredId })
            promptLive = true
        } catch (error: SparkException) {
            promptLive = false
            if (error.problem in setOf(Problem.NOT_FOUND, Problem.DENIED)) show(null)
            throw error
        }
    }

    private fun show(next: Prompt?) {
        if (next == prompt) return
        prompt = next
        answers = (next?.card as? PromptCard.Questions)?.takeUnless { it.continued }?.let(::QuestionForm)
    }

    fun select(modelId: String) {
        if (!idle || model?.id == modelId) return
        desk.write { session = selectModel(target, modelId) }
    }

    fun send() {
        if (!canSend) return
        val message = draft
        val selected = model?.id ?: return
        desk.write { deliver(message, selected) }
    }

    /** Both a new conversation and a reply reach the same typed send, under the write lock. */
    internal suspend fun deliver(message: String, selected: String) {
        val file = (attachment as? Attachment.File)?.preview
        val image = (attachment as? LocalInput.Photo)?.jpeg
        session = desk.api.send(target, message, selected, file?.attachmentId, image)
        if (draft == message) desk.seat.save(recipient, "")
        clearAttachment()
        promptLive = false
    }

    fun stop() {
        if (session?.running != true || !editable) return
        desk.write {
            session = stop(target)
            show(null)
        }
    }

    fun respond(expected: Prompt, answer: Answer) {
        if (!editable || !promptLive || prompt != expected || expected.id == answeredId) return
        if (expected.card == PromptCard.Desktop || (expected.card as? PromptCard.Questions)?.continued == true) return
        desk.write {
            if (prompt != expected) return@write
            promptLive = false
            try {
                session = respond(target, expected, answer)
                answeredId = expected.id
                show(null)
            } catch (error: SparkException) {
                if (error.problem in setOf(Problem.NOT_FOUND, Problem.DENIED) || error.mayHaveCommitted) show(null)
                throw error
            }
        }
    }
}

internal class QuestionForm(val card: PromptCard.Questions) {
    var choices by mutableStateOf(List(card.questions.size) { Choice(emptyList()) })
        private set
    val complete get() = choices.all { it.selected.isNotEmpty() || !it.custom.isNullOrBlank() }

    fun select(question: Int, option: Int) {
        val old = choices[question]
        val multi = card.questions[question].multi
        if (option !in card.questions[question].options.indices) return
        val next = when {
            !multi -> Choice(listOf(option))
            option in old.selected -> old.copy(selected = old.selected - option)
            else -> old.copy(selected = (old.selected + option).sorted())
        }
        choices = choices.toMutableList().apply { set(question, next) }
    }

    fun custom(question: Int, value: String) {
        if (value.length > 2048) return
        val selected = if (card.questions[question].multi || value.isBlank()) choices[question].selected else emptyList()
        choices = choices.toMutableList().apply { set(question, Choice(selected, value.takeUnless { it.isEmpty() })) }
    }

    fun answer() = Answer.Questions(choices.map { it.copy(custom = it.custom?.trim()?.ifEmpty { null }) })
}
