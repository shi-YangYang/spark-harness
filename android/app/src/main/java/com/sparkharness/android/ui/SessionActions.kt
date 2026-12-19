package com.sparkharness.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.sparkharness.android.team.Session
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.Page

private enum class Selection { MODEL, PRESET }

@Composable
internal fun NewSession(desk: Desktop, dismiss: () -> Unit) {
    val overview = desk.overview
    val workspace = desk.workspace ?: return
    var modelId by remember { mutableStateOf(overview.defaultModelId) }
    var presetId by remember { mutableStateOf<String?>(null) }
    var choosing by remember { mutableStateOf<Selection?>(null) }
    val model = overview.models.find { it.id == modelId }
    val preset = overview.presets.find { it.id == presetId }
    when (choosing) {
        Selection.MODEL -> ModelPicker(desk, modelId, { choosing = null }) { modelId = it }
        Selection.PRESET -> Sheet("选择预设", { choosing = null }) {
            RowAction("电脑默认预设", trailing = { if (presetId == null) Checkmark() }) {
                presetId = null
                choosing = null
            }
            overview.presets.forEach { option ->
                RowAction(option.name, trailing = { if (presetId == option.id) Checkmark() }) {
                    presetId = option.id
                    choosing = null
                }
            }
        }
        null -> Sheet(
            "新会话", dismiss,
            footer = {
                Primary("创建会话", enabled = model != null && desk.canWrite) {
                    dismiss()
                    desk.sessions.create(modelId, presetId)
                }
            },
        ) {
            Label("工作区 · ${workspace.label}", Modifier.padding(horizontal = gutter, vertical = 6.dp), lines = 2)
            RowAction("模型", Icons.Outlined.Tune, model?.name ?: "选择模型", trailing = { Chevron() }) {
                choosing = Selection.MODEL
            }
            RowAction("预设", Icons.Outlined.Layers, preset?.name ?: "电脑默认预设", trailing = { Chevron() }) {
                choosing = Selection.PRESET
            }
            Text(
                if (overview.models.isEmpty()) "请先在电脑上配置模型，再刷新。"
                else "手机可回答问题、更新会话待办、单次确认读取工作区文本。写文件或运行程序请在电脑上操作。",
                Modifier.padding(horizontal = gutter, vertical = 8.dp), style = type.bodySmall, color = ink.onSurfaceVariant,
            )
            if (overview.models.isEmpty()) RowAction("刷新", Icons.Outlined.Refresh) { dismiss(); desk.refresh(catalog = true) }
        }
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
        if (desk.page == Page.CHAT) {
            RowAction("刷新模型", Icons.Outlined.Refresh) { dismiss(); desk.refresh(catalog = true) }
        }
    }
}

private enum class Action { RENAME, ARCHIVE, MODEL }

@Composable
internal fun SessionActions(desk: Desktop, session: Session, dismiss: () -> Unit) {
    var action by remember { mutableStateOf<Action?>(null) }
    when (action) {
        Action.MODEL -> ModelPicker(desk, session.modelId, dismiss) { desk.chat?.select(it) }
        Action.RENAME -> {
            var title by remember { mutableStateOf(session.title) }
            val valid = title.isNotBlank() && title.length <= 160 && title.none(Char::isISOControl)
            val save: () -> Unit = {
                if (valid) {
                    dismiss()
                    desk.sessions.rename(session, title)
                }
            }
            AlertDialog(
                onDismissRequest = dismiss, containerColor = ink.surface,
                title = { Text("重命名会话", style = type.titleLarge) },
                text = {
                    OutlinedTextField(
                        title, { title = it }, singleLine = true, isError = !valid, label = { Text("会话标题") },
                        supportingText = { Text("${title.length} / 160") },
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                        keyboardActions = KeyboardActions(onDone = { save() }),
                    )
                },
                dismissButton = { TextButton(onClick = dismiss) { Text("取消") } },
                confirmButton = { TextButton(onClick = save, enabled = valid && desk.canWrite) { Text("保存") } },
            )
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
                RowAction("刷新会话", Icons.Outlined.Refresh) { dismiss(); desk.refresh(catalog = true) }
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
                if (desk.page == Page.CHAT) {
                    Text(
                        "手机可确认单次读取工作区文本、更新会话待办和回答问题。写文件或运行程序请在电脑上操作。",
                        Modifier.padding(gutter), color = ink.onSurfaceVariant, style = type.bodySmall,
                    )
                }
            }
        }
    }
}
