package com.sparkharness.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.sparkharness.android.team.EntryKind
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.Hub

@Composable
internal fun FilesScreen(hub: Hub, desk: Desktop, open: (Menu) -> Unit) {
    val files = desk.files
    val picking = desk.seat.recipient != null
    val directory = files.directory
    val workspace = desk.workspace
    val list = files.list
    val position = list.position
    val parent = directory?.path?.substringBeforeLast('/', "")?.takeIf { it.isNotEmpty() }
    var focusSearch by remember(workspace?.id, directory?.id) { mutableStateOf(false) }
    val search: () -> Unit = {
        focusSearch = true
        files.searching = true
    }
    Column(Modifier.fillMaxSize()) {
        when {
            files.searching -> SearchHeader(files.query, "搜索此目录和子目录", workspace, focusSearch, files::search) { desk.back() }
            directory != null || picking -> Header(
                directory?.name ?: "选择工作区文件",
                if (parent == null) workspace?.label else workspace?.qualify(parent), desk::back,
            ) {
                Tool(Icons.Outlined.Search, "搜索文件", action = search)
                Tool(Icons.Outlined.Refresh, "刷新目录", desk.canRefreshManually) { desk.refresh() }
            }
            else -> WorkspaceHeader(hub, desk, open, search)
        }
        HorizontalDivider(thickness = .5.dp, color = ink.outlineVariant)
        if (desk.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        key(directory?.id, files.term, desk.workspace?.id) {
            PagedColumn(desk, position, list.hasMore, Modifier.fillMaxSize(), PaddingValues(bottom = 24.dp)) {
                if (desk.workspace == null) item { MissingWorkspace(desk, open) }
                else if (list.loaded) {
                    item {
                        val caption = if (files.query.isNotBlank()) "搜索结果" else if (directory == null) "工作区文件" else "目录内容"
                        Label("$caption · ${list.total} 项", Modifier.padding(horizontal = gutter, vertical = space))
                    }
                    if (files.incomplete) {
                        item {
                            Text(
                                "只列出了部分内容，进入子目录可缩小范围。",
                                Modifier.padding(horizontal = gutter, vertical = 6.dp), color = ink.primary, style = type.bodySmall,
                            )
                        }
                    }
                    if (list.rows.isEmpty()) {
                        item {
                            Empty(
                                if (files.query.isBlank()) "此目录没有可见文件" else "未找到匹配文件",
                                icon = Icons.Outlined.FolderOpen,
                            )
                        }
                    }
                    items(list.rows, key = { it.id }) { entry ->
                        val folder = entry.kind == EntryKind.DIRECTORY
                        Row(
                            Modifier.fillMaxWidth().clickable(role = Role.Button) { files.open(entry, position) }
                                .heightIn(min = 58.dp).padding(horizontal = gutter, vertical = 10.dp),
                            horizontalArrangement = Arrangement.spacedBy(space), verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                if (folder) Icons.Outlined.Folder else Icons.Outlined.Description, null,
                                Modifier.size(24.dp), tint = if (folder) ink.primary else ink.onSurfaceVariant,
                            )
                            Column(Modifier.weight(1f)) {
                                Text(entry.name, style = type.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                if (files.query.isNotBlank() && entry.name != entry.path) Label(entry.path, lines = 2)
                            }
                            if (folder) Chevron()
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun PreviewScreen(desk: Desktop) {
    val files = desk.files
    val preview = files.preview
    Column(Modifier.fillMaxSize()) {
        val detail = preview?.let { desk.workspace?.qualify("${number(it.bytes)} 字节") } ?: desk.workspace?.label
        Header(files.selected?.name ?: "文件预览", detail, desk::back) {
            if (preview != null && preview.text.isNotBlank()) Copy(preview.text, "复制文件内容")
        }
        HorizontalDivider(color = ink.outlineVariant)
        if (preview == null) {
            if (desk.loading) Empty("正在读取文件…", loading = true)
            return@Column
        }
        Column(
            Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(gutter),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (preview.path != files.selected?.name) {
                Text(preview.path, color = ink.onSurfaceVariant, style = type.bodySmall)
            }
            if (preview.text.isBlank()) {
                val message = when {
                    preview.bytes == 0L -> "文件为空"
                    preview.truncated -> "节选中没有可显示的文字"
                    else -> "文件中没有可显示的文字"
                }
                Text(message, style = type.bodyMedium)
            } else SelectionContainer { Text(preview.text, style = type.bodyMedium, fontFamily = FontFamily.Monospace) }
        }
        if (preview.text.isBlank()) return@Column
        HorizontalDivider(color = ink.outlineVariant)
        Column(Modifier.padding(horizontal = gutter, vertical = space), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                if (preview.truncated) "发送后，仅上方节选会保存到会话并交给模型。"
                else "发送后，文件全文会保存到会话并交给模型。",
                style = type.bodySmall, color = ink.onSurfaceVariant,
            )
            if (desk.seat.recipient != null) {
                Primary("加入提问", !desk.locked) { desk.attachFile() }
            } else {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(space)) {
                    OutlinedButton(
                        onClick = desk::attachFile, enabled = !desk.locked,
                        modifier = Modifier.weight(1f).heightIn(min = 52.dp), shape = shape.medium,
                        contentPadding = PaddingValues(8.dp),
                    ) { Text("选择会话", style = type.titleMedium) }
                    val continuing = desk.seat.newDrafts.containsKey(preview.workspaceId)
                    Primary(
                        if (continuing) "继续草稿" else "新会话提问", desk.canWrite,
                        modifier = Modifier.weight(1.2f), contentPadding = PaddingValues(8.dp),
                    ) { desk.openDraft(preview) }
                }
            }
        }
    }
}
