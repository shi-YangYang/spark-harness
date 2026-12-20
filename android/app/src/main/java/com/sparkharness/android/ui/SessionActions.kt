package com.sparkharness.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import com.sparkharness.android.team.Session
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.FirstMessage
import com.sparkharness.android.workbench.Page

@Composable
internal fun PresetPicker(desk: Desktop, first: FirstMessage, dismiss: () -> Unit) {
    Sheet("选择预设", dismiss) {
        RowAction("电脑默认预设", trailing = { if (first.defaultPreset) Checkmark() }) {
            first.selectPreset(null)
            dismiss()
        }
        desk.overview.presets.forEach { option ->
            RowAction(option.name, trailing = { if (first.preset?.id == option.id) Checkmark() }) {
                first.selectPreset(option.id)
                dismiss()
            }
        }
        RowAction("刷新预设", Icons.Outlined.Refresh) { dismiss(); desk.refresh(catalog = true) }
    }
}

@Composable
internal fun Checkmark() {
    Icon(Icons.Outlined.Check, "当前选择", tint = ink.primary)
}

@Composable
internal fun Chevron() {
    Icon(Icons.Outlined.ChevronRight, null, tint = ink.onSurfaceVariant)
}

@Composable
internal fun ModelPicker(desk: Desktop, current: String?, dismiss: () -> Unit, select: (String) -> Unit) {
    Sheet("选择模型", dismiss) {
        if (desk.overview.models.isEmpty()) Empty("没有可用模型", "请先在电脑上配置模型。", Icons.Outlined.Tune)
        desk.overview.models.forEach { item ->
            val tags = listOfNotNull(
                "电脑默认".takeIf { item.id == desk.overview.defaultModelId }, "支持图片".takeIf { item.vision },
            )
            RowAction(item.name, detail = tags.joinToString(" · "), trailing = { if (item.id == current) Checkmark() }) {
                select(item.id)
                dismiss()
            }
        }
        RowAction("刷新模型", Icons.Outlined.Refresh) { dismiss(); desk.refresh(catalog = true) }
    }
}

private enum class Action { RENAME, ARCHIVE, MODEL }

@Composable
internal fun SessionActions(desk: Desktop, session: Session, dismiss: () -> Unit) {
    var action by remember { mutableStateOf<Action?>(null) }
    when (action) {
        Action.MODEL -> ModelPicker(desk, session.modelId, dismiss) { desk.chat?.select(it) }
        Action.RENAME -> {
            val focus = remember { FocusRequester() }
            var title by remember(session.id) {
                mutableStateOf(TextFieldValue(session.title, TextRange(0, session.title.length)))
            }
            val text = title.text
            val valid = text.isNotBlank() && text.length <= 160 && text.none(Char::isISOControl)
            val canSave = valid && desk.canWrite && text.trim() != session.title
            val save: () -> Unit = {
                if (canSave) {
                    dismiss()
                    desk.sessions.rename(session, text)
                }
            }
            Sheet(
                "重命名会话", dismiss, hasInput = true,
                footer = {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(space)) {
                        TextButton(onClick = dismiss) { Text("取消") }
                        Primary("保存", canSave, modifier = Modifier.weight(1f), click = save)
                    }
                },
            ) { layout ->
                LaunchedEffect(Unit) { focus.requestFocus() }
                val count: @Composable () -> Unit = { Text("${text.length} / 160", style = type.bodySmall) }
                OutlinedTextField(
                    title, { title = it }, singleLine = true, shape = shape.medium,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = gutter, vertical = 4.dp).focusRequester(focus),
                    isError = !valid, label = { Text("会话标题") },
                    suffix = if (layout.inputOnly) count else null,
                    supportingText = if (layout.inputOnly) null else count,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { save() }),
                )
            }
        }
        Action.ARCHIVE -> Confirmation(
            "归档会话？", "归档后保留消息，恢复会话后可继续提问。", "归档", dismiss,
        ) { dismiss(); desk.sessions.archive(session) }
        null -> Sheet(session.title, dismiss) {
            val enabled = desk.canWrite
            desk.workspace?.takeIf { it.sameName }?.let {
                Label(it.label, Modifier.padding(horizontal = gutter, vertical = 6.dp))
            }
            if (desk.page == Page.CHAT) {
                if (desk.error != null || !session.archived && desk.chat?.promptLive == false) {
                    RowAction("刷新会话", Icons.Outlined.Refresh) { dismiss(); desk.refresh(catalog = true) }
                }
                if (!session.archived) {
                    RowAction("切换模型", Icons.Outlined.Tune, desk.chat?.model?.name, desk.chat?.idle == true) {
                        action = Action.MODEL
                    }
                }
            }
            if (session.archived) {
                RowAction("恢复会话", Icons.Outlined.Unarchive, enabled = enabled) {
                    dismiss()
                    desk.sessions.archive(session)
                }
            } else {
                RowAction(if (session.pinned) "取消置顶" else "置顶", Icons.Outlined.PushPin, enabled = enabled) {
                    dismiss()
                    desk.sessions.pin(session)
                }
                RowAction("重命名", Icons.Outlined.Edit, enabled = enabled) { action = Action.RENAME }
                RowAction(
                    "归档", Icons.Outlined.Archive, if (session.running) "请等待生成结束" else null,
                    enabled && !session.running,
                ) { action = Action.ARCHIVE }
            }
        }
    }
}
