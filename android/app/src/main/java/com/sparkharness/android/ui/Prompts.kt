package com.sparkharness.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.outlined.VerifiedUser
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.sparkharness.android.team.Answer
import com.sparkharness.android.team.ApprovalTool
import com.sparkharness.android.team.Prompt
import com.sparkharness.android.team.PromptCard
import com.sparkharness.android.workbench.Chat
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.QuestionForm

@Composable
internal fun PendingStrip(desk: Desktop, chat: Chat, prompt: Prompt, inline: Boolean) {
    val card = prompt.card
    val caption = when (card) {
        is PromptCard.Approval -> when (card.tool) {
            ApprovalTool.READ -> "读取工作区文件"
            ApprovalTool.TODO_WRITE -> "更新本会话待办"
            ApprovalTool.ASK_USER_QUESTION -> "向你提问"
        }
        is PromptCard.Questions -> if (card.continued) null else card.questions.first().question
        PromptCard.Desktop -> null
    }
    if (caption == null) {
        Banner(if (inline) "请在电脑上处理" else "这项请求需要在电脑上处理。", false)
        return
    }
    var expanded by remember { mutableStateOf(false) }
    val enabled = chat.editable && chat.promptLive && !desk.locked
    val approval = card is PromptCard.Approval
    val focus = LocalFocusManager.current
    Surface(
        onClick = { focus.clearFocus(); expanded = true },
        enabled = enabled, color = ink.primaryContainer, contentColor = ink.onPrimaryContainer,
        modifier = (if (inline) Modifier else Modifier.fillMaxWidth()).semantics { liveRegion = LiveRegionMode.Polite },
    ) {
        Row(
            Modifier.heightIn(min = 60.dp).padding(horizontal = if (inline) 8.dp else gutter, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically,
        ) {
            if (!inline) {
                Icon(if (approval) Icons.Outlined.VerifiedUser else Icons.AutoMirrored.Outlined.HelpOutline, null)
                Text(caption, Modifier.weight(1f), style = type.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Text(if (approval) "查看请求" else "回答问题", style = type.labelLarge)
            Chevron()
        }
    }
    if (!expanded) return
    val respond: (Answer) -> Unit = {
        expanded = false
        chat.respond(prompt, it)
    }
    when (card) {
        is PromptCard.Approval -> Sheet(
            caption, { expanded = false },
            footer = {
                Row(horizontalArrangement = Arrangement.spacedBy(space), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedButton(
                        { respond(Answer.Approval(false)) }, Modifier.weight(1f).heightIn(min = 52.dp),
                        enabled = enabled, shape = shape.medium,
                    ) { Text("拒绝") }
                    Primary("仅允许这次", enabled, modifier = Modifier.weight(1.7f)) { respond(Answer.Approval(true)) }
                }
            },
        ) { layout ->
            Column(
                Modifier.padding(horizontal = gutter, vertical = if (layout.compact) 8.dp else gutter),
                verticalArrangement = Arrangement.spacedBy(space),
            ) {
                SelectionContainer { Text(card.reason, style = type.bodyLarge) }
                Text("不会更改电脑上的权限。", style = type.bodySmall, color = ink.onSurfaceVariant)
            }
        }
        is PromptCard.Questions -> chat.answers?.let { form ->
            Sheet(
                "回答问题", { expanded = false }, hasInput = true,
                footer = {
                    Row(horizontalArrangement = Arrangement.spacedBy(space), verticalAlignment = Alignment.CenterVertically) {
                        if (card.cancellable) {
                            TextButton({ respond(Answer.Cancel) }, enabled = enabled) { Text("取消提问") }
                        }
                        Primary("提交回答", enabled && form.complete, modifier = Modifier.weight(1f)) {
                            respond(form.answer())
                        }
                    }
                },
            ) { layout -> Questions(form, enabled, layout) }
        }
        PromptCard.Desktop -> Unit
    }
}

@Composable
private fun Questions(form: QuestionForm, enabled: Boolean, layout: SheetLayout) {
    val questions = form.card.questions
    val gap = if (layout.compact) 4.dp else 7.dp
    questions.forEachIndexed { index, question ->
        val choice = form.choices[index]
        Column(
            Modifier.padding(horizontal = gutter, vertical = if (layout.compact) gap else space),
            verticalArrangement = Arrangement.spacedBy(gap),
        ) {
            val selectors = if (question.options.isEmpty()) null else if (question.multi) "多选" else "单选"
            val progress = if (questions.size > 1) "${index + 1} / ${questions.size}" else null
            val title = listOfNotNull(progress, question.header, selectors)
            if (title.isNotEmpty()) Text(title.joinToString(" · "), style = type.labelMedium, color = ink.primary)
            Text(question.question, style = type.titleMedium)
            question.detail?.let { Text(it, style = type.bodyMedium, color = ink.onSurfaceVariant) }
            question.options.forEachIndexed { optionIndex, option ->
                val selected = optionIndex in choice.selected
                Row(
                    Modifier.fillMaxWidth().clip(shape.small).selectable(
                        selected = selected, enabled = enabled, role = if (question.multi) Role.Checkbox else Role.RadioButton,
                    ) { form.select(index, optionIndex) }.heightIn(min = 48.dp).padding(horizontal = 6.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(space),
                ) {
                    if (question.multi) Checkbox(selected, null, enabled = enabled)
                    else RadioButton(selected, null, enabled = enabled)
                    Column {
                        Text(option.label, style = type.bodyLarge)
                        option.description?.let { Text(it, style = type.bodySmall, color = ink.onSurfaceVariant) }
                    }
                }
            }
            val length = choice.custom?.length ?: 0
            val count: (@Composable () -> Unit)? = if (length > 1700) {
                { Text("$length / 2048", style = type.bodySmall) }
            } else null
            // Bound the field, not its line count: multiline edits scroll to the caret even
            // when the parent is itself a scrollable list of questions.
            OutlinedTextField(
                choice.custom.orEmpty(), { form.custom(index, it) }, Modifier.fillMaxWidth().heightIn(max = layout.fieldLimit),
                label = { Text(if (question.options.isEmpty()) "你的回答" else "自定义回答") },
                maxLines = 5, enabled = enabled, shape = shape.medium,
                suffix = if (layout.inputOnly) count else null,
                supportingText = if (layout.inputOnly) null else count,
            )
        }
        if (index < questions.lastIndex) HorizontalDivider(color = ink.outlineVariant)
    }
}
