package com.sparkharness.android.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.InsertDriveFile
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import com.sparkharness.android.team.Outcome
import com.sparkharness.android.team.Role
import com.sparkharness.android.workbench.*

private enum class ChatMenu { MODEL, ATTACH, MORE }

@Composable
internal fun Conversation(desk: Desktop, chat: Chat, layout: EditorLayout, pick: (ImportKind) -> Unit) {
    var menu by remember { mutableStateOf<ChatMenu?>(null) }
    val item = chat.session
    val ticket = desk.seat.picking
    val dismiss: () -> Unit = { menu = null }
    LaunchedEffect(ticket?.result, item?.id) { if (ticket != null && item != null) chat.insert(ticket) }
    Column(Modifier.fillMaxSize()) {
        val editingOnly = layout.editingOnly && item?.archived == false
        if (!editingOnly) {
            Header(item?.title ?: "会话", desk.workspace?.label, desk::back) {
                if (item != null) Tool(Icons.Outlined.MoreHoriz, "会话操作", !desk.locked) { menu = ChatMenu.MORE }
            }
            HorizontalDivider(thickness = .5.dp, color = ink.outlineVariant)
        }
        val rows = remember(chat.log.rows) {
            chat.log.rows.map { Line(it.index, it.text, it.role == Role.USER, truncated = it.truncated, partial = it.partial) }
        }
        TranscriptView(
            desk, rows, chat.log.hasEarlier, chat.log.loaded, hidden = editingOnly,
            empty = {
                if (!layout.compact && item?.running != true && chat.prompt == null) {
                    Empty("暂无消息", icon = Icons.Outlined.ChatBubbleOutline)
                }
            },
            tail = {
                when {
                    item?.running == true && chat.prompt == null && rows.lastOrNull()?.partial != true -> {
                        Row(
                            Modifier.padding(vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp),
                        ) {
                            CircularProgressIndicator(Modifier.size(15.dp), strokeWidth = 2.dp)
                            Label("正在生成…")
                        }
                    }
                    item != null && !item.running && item.outcome != null -> {
                        val label = when (item.outcome) {
                            Outcome.COMPLETED -> if (rows.lastOrNull()?.human == false) null else "已完成"
                            Outcome.STOPPED -> "已停止"
                            Outcome.INTERRUPTED -> "回答已中断，可以继续提问"
                            Outcome.LIMITED -> "已到输出上限，可以继续提问"
                            Outcome.FAILED -> item.officialFailure?.hint ?: "生成失败，请在电脑上检查模型后重新提问"
                        }
                        if (label != null) Label(label, Modifier.padding(vertical = 4.dp), lines = 3)
                    }
                }
            },
        )
        if (item == null) return@Column
        if (item.archived) {
            Banner("此会话已归档", false, "恢复会话", { desk.sessions.archive(item) })
        } else {
            if (chat.importing) LinearProgressIndicator(Modifier.fillMaxWidth())
            EditorNotice(layout.singleRow, notice = {
                chat.prompt?.let { pending -> key(pending.id) { PendingStrip(desk, chat, pending, layout.singleRow) } }
            }) {
                Composer(
                    chat::draft, chat::edit, chat.editable, chat.canSend, layout,
                    attach = if (chat.attachment == null) ({ menu = ChatMenu.ATTACH }) else null,
                    stop = if (item.running) chat::stop else null,
                    details = { chat.attachment?.let { AttachmentRow(chat, it, layout.singleRow) } },
                    options = if (layout.compact || chat.prompt != null) null else {
                        {
                            ComposerChoice(
                                Icons.Outlined.Tune, "切换模型", chat.model?.name ?: "请选择可用模型",
                                chat.idle, Modifier.weight(1f),
                            ) { menu = ChatMenu.MODEL }
                            if (chat.draft.length > 12_000) Label("${chat.draft.length} / 16384")
                        }
                    },
                    send = chat::send,
                )
            }
        }
    }
    when (menu) {
        ChatMenu.MODEL -> ModelPicker(desk, chat.model?.id, dismiss, chat::select)
        ChatMenu.MORE -> if (item != null) SessionActions(desk, item, dismiss)
        ChatMenu.ATTACH -> AttachmentPicker(desk, chat, dismiss, pick)
        null -> Unit
    }
}

@Composable
internal fun AttachmentPicker(
    desk: Desktop, editor: MessageEditor, dismiss: () -> Unit, pick: (ImportKind) -> Unit,
) {
    Sheet("添加到消息", dismiss) {
        RowAction("工作区文件", Icons.Outlined.FolderOpen, desk.workspace?.label) {
            dismiss()
            desk.pickFile()
        }
        RowAction("手机文本", Icons.Outlined.Description, "导入后可编辑") {
            dismiss()
            pick(ImportKind.TEXT)
        }
        val vision = editor.model?.vision == true
        RowAction(
            "手机图片", Icons.Outlined.Photo,
            if (vision) null else "请先切换到支持图片的模型", enabled = vision,
        ) { dismiss(); pick(ImportKind.IMAGE) }
        Text(
            "发送后，所选内容将随问题保存到会话并交给模型。",
            Modifier.padding(gutter), style = type.bodySmall, color = ink.onSurfaceVariant,
        )
    }
}

@Composable
internal fun AttachmentRow(editor: MessageEditor, value: Attachment, inline: Boolean) {
    val inset = if (inline) 6.dp else gutter
    Surface(
        Modifier.padding(start = inset, end = if (inline) 0.dp else gutter).fillMaxWidth(),
        shape = shape.medium, color = ink.surfaceContainerLow,
    ) {
        Row(
            Modifier.padding(start = if (inline) 6.dp else space).padding(vertical = if (inline) 2.dp else 6.dp),
            horizontalArrangement = Arrangement.spacedBy(if (inline) 0.dp else space), verticalAlignment = Alignment.CenterVertically,
        ) {
            when (value) {
                is Attachment.File -> {
                    if (!inline) Icon(Icons.AutoMirrored.Outlined.InsertDriveFile, null, tint = ink.primary)
                    Column(Modifier.weight(1f)) {
                        Label(value.preview.path, color = ink.onSurface)
                        val scope = if (value.preview.truncated) "节选" else "全文"
                        Label(if (inline) "附带$scope" else "随消息发送$scope")
                    }
                }
                is LocalInput.Photo -> {
                    if (!inline) {
                        val image = remember(value) {
                            BitmapFactory.decodeByteArray(value.jpeg, 0, value.jpeg.size)?.asImageBitmap()
                        }
                        if (image != null) {
                            Image(image, "图片预览", Modifier.size(48.dp).clip(shape.small), contentScale = ContentScale.Crop)
                        }
                    }
                    Column(Modifier.weight(1f)) {
                        val size = "${value.width} × ${value.height} · ${(value.jpeg.size + 1023) / 1024} KB"
                        Label(if (inline) "图片" else size, color = ink.onSurface)
                        val supported = editor.model?.vision == true
                        if (inline) Label(if (supported) "已压缩" else "需换模型")
                        else Label(if (supported) "图片已压缩" else "请切换到支持图片的模型")
                    }
                }
            }
            Tool(Icons.Outlined.Close, "移除附件", editor.editable) { editor.removeAttachment() }
        }
    }
}
