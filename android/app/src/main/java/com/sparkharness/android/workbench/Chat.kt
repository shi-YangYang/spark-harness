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
import com.sparkharness.android.team.Target
import com.sparkharness.android.team.Workbench

internal class Chat(private val desk: Desktop, val target: Target, initial: Attachment? = null) {
    val log = Transcript()
    var session by mutableStateOf<Session?>(null)
        private set
    var prompt by mutableStateOf<Prompt?>(null)
        private set
    var promptLive by mutableStateOf(false)
        private set
    var answers by mutableStateOf<QuestionForm?>(null)
        private set
    private var answeredId: String? = null
    var attachment by mutableStateOf(initial)
        private set
    val model get() = desk.overview.models.find { it.id == session?.modelId }
    val draft get() = desk.seat.drafts[target].orEmpty()
    val importing get() = desk.seat.picking?.target == target
    val editable get() = desk.chat === this && desk.canWrite && !importing && session?.archived == false
    val idle get() = editable && session?.running == false && prompt == null
    val canSend get() = idle && promptLive && draft.isNotBlank() && model != null &&
        (attachment !is LocalInput.Photo || model?.vision == true)

    suspend fun load(earlier: Boolean, onlyOutput: Boolean = false) {
        val page = try {
            if (earlier) desk.api.history(target, before = log.oldest)
            else desk.api.history(target, after = log.newest)
        } catch (error: SparkException) {
            promptLive = false
            if (error.problem == Problem.DENIED || error.problem == Problem.NOT_FOUND) {
                show(null)
                session = null
                attachment = null
                log.clear()
            }
            throw error
        }
        log.accept(page, earlier)
        session = page.session
        if (page.session.archived) {
            show(null)
            attachment = null
            return
        }
        if (onlyOutput && promptLive && prompt == null) return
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

    fun edit(value: String) {
        if (value.length > Workbench.MAX_TEXT) desk.error = "消息最多 16,384 字。"
        else if (value.isEmpty()) desk.seat.drafts.remove(target)
        else desk.seat.drafts[target] = value
    }

    fun select(modelId: String) {
        if (!idle || model?.id == modelId) return
        desk.write { session = selectModel(target, modelId) }
    }

    fun send() {
        if (!canSend) return
        val message = draft
        val file = (attachment as? Attachment.File)?.preview
        val image = (attachment as? LocalInput.Photo)?.jpeg
        val selected = model?.id ?: return
        desk.write {
            session = send(target, message, selected, file?.attachmentId, image)
            if (draft == message) edit("")
            attachment = null
            promptLive = false
        }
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

    fun beginImport(kind: ImportKind): Boolean {
        if (!editable || attachment != null || kind == ImportKind.IMAGE && model?.vision != true) return false
        desk.seat.picking = ImportTicket(target, kind)
        return true
    }

    fun insert(ticket: ImportTicket) {
        if (desk.seat.picking !== ticket || target != ticket.target || desk.chat !== this || session == null) return
        val input = ticket.result ?: return
        desk.seat.picking = null
        if (session?.archived == true) return
        when (input) {
            is LocalInput.Error -> desk.error = input.hint
            is LocalInput.Photo -> attachment = input
            is LocalInput.Text -> {
                val joined = if (draft.isEmpty()) input.text else draft + "\n" + input.text
                if (joined.length > Workbench.MAX_TEXT) desk.error = "合并后超过 16,384 字，请缩短后再添加。"
                else edit(joined)
            }
        }
    }

    fun removeAttachment() { attachment = null }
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
