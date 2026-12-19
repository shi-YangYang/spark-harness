package com.sparkharness.android.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.sparkharness.android.team.Outcome
import com.sparkharness.android.team.Role
import com.sparkharness.android.workbench.*

private enum class ChatMenu { MODEL, ATTACH, MORE }

@Composable
internal fun Conversation(desk: Desktop, chat: Chat, compact: Boolean, pick: (ImportKind) -> Unit) {
    var menu by remember { mutableStateOf<ChatMenu?>(null) }
    val item = chat.session
    val ticket = desk.seat.picking
    val dismiss: () -> Unit = { menu = null }
    LaunchedEffect(ticket?.result, item?.id) { if (ticket != null && item != null) chat.insert(ticket) }
    Column(Modifier.fillMaxSize()) {
        Header(item?.title ?: "会话", desk.workspace?.label, desk::back) {
            if (item != null) Tool(Icons.Outlined.MoreHoriz, "会话操作", !desk.locked) { menu = ChatMenu.MORE }
        }
        HorizontalDivider(thickness = .5.dp, color = ink.outlineVariant)
        val rows = remember(chat.log.rows) {
            chat.log.rows.map { Line(it.index, it.text, it.role == Role.USER, truncated = it.truncated, partial = it.partial) }
        }
        TranscriptView(
            desk, rows, chat.log.hasEarlier, chat.log.loaded,
            empty = {
                if (!compact && item?.running != true && chat.prompt == null) {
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
                            Outcome.FAILED -> "生成失败，请在电脑上检查模型后重新提问"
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
            chat.prompt?.let { pending -> key(pending.id) { PendingStrip(desk, chat, pending) } }
            if (!compact && chat.prompt == null) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        Modifier.weight(1f, fill = false).heightIn(min = 48.dp).clip(shape.medium)
                            .clickable(enabled = chat.idle) { menu = ChatMenu.MODEL }
                            .semantics { contentDescription = "切换模型" }.padding(horizontal = 9.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Icon(Icons.Outlined.Tune, null, Modifier.size(17.dp), tint = ink.primary)
                        Text(
                            chat.model?.name ?: "请选择可用模型", Modifier.weight(1f, fill = false),
                            color = if (chat.model == null) ink.primary else ink.onSurfaceVariant,
                            style = type.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        )
                        if (chat.idle) Icon(Icons.Outlined.ExpandMore, null, Modifier.size(18.dp), tint = ink.onSurfaceVariant)
                    }
                    if (chat.draft.length > 12_000) Label("${chat.draft.length} / 16384")
                }
            }
            if (chat.importing) LinearProgressIndicator(Modifier.fillMaxWidth())
            chat.attachment?.let { AttachmentRow(chat, it) }
            Composer(
                chat.draft, chat::edit, chat.editable, chat.canSend, compact,
                attach = if (chat.attachment == null) ({ menu = ChatMenu.ATTACH }) else null,
                stop = if (item.running) chat::stop else null, send = chat::send,
            )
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
internal fun AttachmentRow(editor: MessageEditor, value: Attachment) {
    Surface(
        Modifier.padding(horizontal = gutter).fillMaxWidth(), shape = shape.medium, color = ink.surfaceContainerLow,
    ) {
        Row(
            Modifier.padding(start = space, top = 6.dp, bottom = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(space), verticalAlignment = Alignment.CenterVertically,
        ) {
            when (value) {
                is Attachment.File -> {
                    Icon(Icons.AutoMirrored.Outlined.InsertDriveFile, null, tint = ink.primary)
                    Column(Modifier.weight(1f)) {
                        Label(value.preview.path, color = ink.onSurface)
                        Label(if (value.preview.truncated) "随消息发送节选" else "随消息发送全文")
                    }
                }
                is LocalInput.Photo -> {
                    val image = remember(value) {
                        BitmapFactory.decodeByteArray(value.jpeg, 0, value.jpeg.size)?.asImageBitmap()
                    }
                    if (image != null) {
                        Image(image, "图片预览", Modifier.size(48.dp).clip(shape.small), contentScale = ContentScale.Crop)
                    }
                    Column(Modifier.weight(1f)) {
                        Label("${value.width} × ${value.height} · ${(value.jpeg.size + 1023) / 1024} KB", color = ink.onSurface)
                        Label(if (editor.model?.vision == true) "图片已压缩" else "请切换到支持图片的模型")
                    }
                }
            }
            Tool(Icons.Outlined.Close, "移除附件", editor.editable) { editor.removeAttachment() }
        }
    }
}
