package com.sparkharness.android.workbench

import com.sparkharness.android.team.Problem
import com.sparkharness.android.team.SparkException
import com.sparkharness.android.team.checkedText

internal class FirstMessage(
    desk: Desktop,
    private val first: Recipient.New,
    initial: Attachment?,
    val focusOnOpen: Boolean,
) : MessageEditor(desk, first, initial) {
    override val editable get() = active
    override val model get() = desk.overview.models.find { it.id == first.modelId }
    val preset get() = desk.overview.presets.find { it.id == first.presetId }
    val defaultPreset get() = first.presetId == null
    val canSend get() = editable && !desk.loading && validMessage && (defaultPreset || preset != null)

    fun useDefaultIfUnset() {
        // Keep an existing selection on resume, even if temporarily unavailable.
        if (first.modelId == null) first.modelId = desk.overview.defaultModelId
    }

    fun selectModel(id: String) {
        if (editable && desk.overview.models.any { it.id == id }) first.modelId = id
    }

    fun selectPreset(id: String?) {
        if (editable && (id == null || desk.overview.presets.any { it.id == id })) first.presetId = id
    }

    fun send() {
        if (!canSend) return
        val message = draft
        val selected = model?.id ?: return
        val presetId = first.presetId
        // Reject invalid pasted text before the first remote mutation, not after creation.
        try {
            checkedText(message)
        } catch (_: SparkException) {
            desk.error = "消息含无效字符或电脑专用引用，请修改后发送。"
            return
        }
        desk.write {
            val created = try {
                create(first.workspaceId, selected, presetId)
            } catch (failure: SparkException) {
                // Older desktops can fail model selection or lookup after creating the session.
                // Guard the draft before a NOT_FOUND catalog refresh can replace the error.
                when (failure.problem) {
                    Problem.UNAVAILABLE, Problem.BUSY, Problem.DENIED, Problem.NOT_FOUND -> desk.seat.uncertain = true
                    else -> Unit
                }
                throw failure
            }
            val chat = desk.acceptCreated(this@FirstMessage, created)
            if (created.archived || created.running) throw SparkException(Problem.BUSY)
            if (created.modelId != null && created.modelId != selected) throw SparkException(Problem.UNAVAILABLE)
            chat.deliver(message, selected)
        }
    }
}
