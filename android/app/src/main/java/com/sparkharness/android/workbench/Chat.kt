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
    private val address: Recipient.Existing,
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
            else desk.api.history(target, after = log.newest, sendReceipt = desk.seat.unresolvedSend)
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
        val receipt = page.sendReceipt
        if (receipt != null && desk.confirmSend(this, receipt)) sent()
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
            if (pending.session.running || pending.session.archived) session = pending.session
            show(pending.prompt?.takeUnless { pending.session.archived || it.id == answeredId })
            promptLive = true
        } catch (error: SparkException) {
            promptLive = false
            if (error.problem in setOf(Problem.NOT_FOUND, Problem.DENIED)) show(null)
            throw error
        }
    }

    private fun show(next: Prompt?) {
        if (next != null && next == prompt) return
        prompt = next
        val card = (next?.card as? PromptCard.Questions)?.takeUnless { it.continued }
        val draft = address.answerDraft?.takeIf { it.key == next?.draftKey && it.choices.size == card?.questions?.size }
        address.answerDraft = draft
        answers = card?.let { QuestionForm(it, draft?.choices, ::saveAnswer) }
    }

    private fun saveAnswer(form: QuestionForm) {
        val key = prompt?.draftKey ?: return
        if (answers !== form || !editable || !promptLive) return
        address.answerDraft = if (form.choices.any { it.filled }) QuestionDraft(key, form.choices) else null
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
        try {
            session = desk.api.send(target, message, selected, file?.attachmentId, image) {
                address.sendRequest = it
            }
        } catch (failure: SparkException) {
            if (!failure.mayHaveCommitted) address.sendRequest = null
            throw failure
        }
        if (desk.chat === this && address.sendRequest != null) sent()
    }

    private fun sent() {
        desk.seat.save(recipient, "")
        clearAttachment()
        promptLive = false
    }

    fun stop() {
        if (session?.running != true || !editable) return
        desk.write { finishPrompt { stop(target) } }
    }

    fun respond(expected: Prompt, answer: Answer) {
        if (!editable || !promptLive || prompt != expected || expected.id == answeredId) return
        if (expected.card == PromptCard.Desktop || (expected.card as? PromptCard.Questions)?.continued == true) return
        desk.write {
            if (prompt != expected) return@write
            promptLive = false
            finishPrompt { respond(target, expected, answer) }
            answeredId = expected.id
        }
    }

    private suspend fun finishPrompt(change: suspend () -> Session) {
        // A disconnect after submission can leave the result unknown. Restore only a definite rejection.
        val draft = address.answerDraft
        address.answerDraft = null
        try {
            session = change()
            show(null)
        } catch (error: SparkException) {
            if (error.problem in setOf(Problem.NOT_FOUND, Problem.DENIED) || error.mayHaveCommitted) show(null)
            else address.answerDraft = draft
            throw error
        }
    }
}

/** Stored on the current recipient only. Neither the question nor its submission id survives here. */
internal class QuestionDraft(val key: String, val choices: List<Choice>)

private val Choice.filled get() = selected.isNotEmpty() || !custom.isNullOrBlank()

internal class QuestionForm(
    val card: PromptCard.Questions,
    initial: List<Choice>? = null,
    private val edited: (QuestionForm) -> Unit = {},
) {
    var choices by mutableStateOf(initial ?: List(card.questions.size) { Choice(emptyList()) })
        private set
    val complete get() = choices.all { it.filled }

    private fun update(question: Int, value: Choice) {
        choices = choices.toMutableList().apply { set(question, value) }
        edited(this)
    }

    fun select(question: Int, option: Int) {
        val old = choices[question]
        val multi = card.questions[question].multi
        if (option !in card.questions[question].options.indices) return
        val next = when {
            !multi -> Choice(listOf(option))
            option in old.selected -> old.copy(selected = old.selected - option)
            else -> old.copy(selected = (old.selected + option).sorted())
        }
        update(question, next)
    }

    fun custom(question: Int, value: String) {
        if (value.length > 2048) return
        val selected = if (card.questions[question].multi || value.isBlank()) choices[question].selected else emptyList()
        update(question, Choice(selected, value.takeUnless { it.isEmpty() }))
    }

    fun answer() = Answer.Questions(choices.map { it.copy(custom = it.custom?.trim()?.ifEmpty { null }) })
}
