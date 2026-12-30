package com.sparkharness.android.workbench

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.sparkharness.android.team.Model
import com.sparkharness.android.team.Target
import com.sparkharness.android.team.Workbench

/** A first message has a workspace, not a session id. Only this in-memory address
 * (never a live attachment or a desktop link) survives a trip to the picker. */
internal sealed class Recipient(val workspaceId: String, initial: String) {
    // Keep the live input (including indentation) through a trip to the attachment picker.
    var text by mutableStateOf(initial)

    class Existing(val target: Target, initial: String) : Recipient(target.workspaceId, initial) {
        var sendRequest: String? = null
        var answerDraft by mutableStateOf<QuestionDraft?>(null)
    }
    class New(workspaceId: String) : Recipient(workspaceId, "") {
        var modelId by mutableStateOf<String?>(null)
        var presetId by mutableStateOf<String?>(null)
    }
}

internal sealed class MessageEditor(
    protected val desk: Desktop,
    val recipient: Recipient,
    initial: Attachment?,
) {
    var attachment by mutableStateOf(initial)
        private set
    val draft get() = recipient.text
    val importing get() = desk.seat.picking?.recipient === recipient
    protected val active get() = desk.editor === this && desk.canWrite && !importing
    protected val validMessage get() = draft.isNotBlank() && model != null &&
        (attachment !is LocalInput.Photo || model?.vision == true)
    abstract val editable: Boolean
    abstract val model: Model?

    fun edit(value: String) {
        if (!editable) return
        if (value.length > Workbench.MAX_TEXT) desk.error = "消息最多 16,384 字。"
        else desk.seat.save(recipient, value)
    }

    fun beginImport(kind: ImportKind): Boolean {
        if (!editable || attachment != null || kind == ImportKind.IMAGE && model?.vision != true) return false
        desk.seat.picking = ImportTicket(recipient, kind)
        return true
    }

    fun insert(ticket: ImportTicket) {
        if (desk.seat.picking !== ticket || recipient !== ticket.recipient || desk.editor !== this) return
        val input = ticket.result ?: return
        desk.seat.picking = null
        if (!editable) return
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

    fun removeAttachment() {
        if (editable) attachment = null
    }

    protected fun clearAttachment() { attachment = null }
}
