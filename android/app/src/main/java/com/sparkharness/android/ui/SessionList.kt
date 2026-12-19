package com.sparkharness.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.sparkharness.android.team.Session
import com.sparkharness.android.team.Target
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.Hub

@Composable
internal fun SessionList(hub: Hub, desk: Desktop, open: (Menu) -> Unit) {
    val seat = desk.seat
    val sessions = desk.sessions
    val list = sessions.list
    var focusSearch by remember(seat.workspace) { mutableStateOf(false) }
    val pendingFile = desk.toAttach
    var item by remember(seat.workspace) { mutableStateOf<Session?>(null) }
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
            if (seat.searching) {
                SearchHeader(seat.search, "搜索标题或消息", desk.workspace, focusSearch, sessions::search, sessions::endSearch)
            } else WorkspaceHeader(hub, desk, open) {
                focusSearch = true
                seat.searching = true
            }
            if (pendingFile != null) {
                Banner("选择会话 · ${pendingFile.path}", false, dismiss = desk::removePendingFile)
            } else if (desk.workspace != null) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically,
                ) {
                    listOf(false, true).forEach { archived ->
                        val selected = seat.archived == archived
                        TextButton(onClick = { sessions.archiveTab(archived) }, enabled = !desk.locked) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Text(
                                    if (archived) "已归档" else "最近会话",
                                    style = if (selected) type.titleMedium else type.bodyLarge,
                                    color = if (selected) ink.primary else ink.onSurfaceVariant,
                                )
                                Spacer(Modifier.height(5.dp))
                                Box(
                                    Modifier.size(22.dp, 3.dp)
                                        .background(if (selected) ink.primary else ink.surface, CircleShape),
                                )
                            }
                        }
                    }
                    Spacer(Modifier.weight(1f))
                    if (list.loaded) Label("${list.total} 个会话", Modifier.padding(end = space))
                }
            }
            HorizontalDivider(color = ink.outlineVariant, thickness = .5.dp)
            if (desk.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
            key(seat.workspace, seat.archived, seat.search) {
                PagedColumn(
                    desk, list.position, list.hasMore, Modifier.fillMaxWidth().weight(1f),
                    contentPadding = PaddingValues(top = 8.dp, bottom = 102.dp),
                ) {
                    if (desk.workspace == null) item { MissingWorkspace(desk, open) }
                    else if (list.rows.isEmpty()) {
                        item {
                            Spacer(Modifier.height(30.dp))
                            when {
                                !list.loaded -> Unit
                                seat.search.isNotBlank() -> Empty("没有匹配的会话", icon = Icons.Outlined.Search)
                                seat.archived -> Empty("没有已归档会话", icon = Icons.Outlined.Archive)
                                else -> Empty("暂无会话", icon = Icons.Outlined.ChatBubbleOutline)
                            }
                        }
                    } else {
                        val pinned = list.rows.filter { it.pinned }
                        val recent = list.rows.filterNot { it.pinned }
                        for (group in listOf(pinned, recent)) {
                            if (group.isEmpty()) continue
                            if (pinned.isNotEmpty()) {
                                item {
                                    Label(
                                        if (group === pinned) "置顶" else "其他会话",
                                        Modifier.padding(horizontal = gutter, vertical = 8.dp),
                                    )
                                }
                            }
                            items(group, key = { it.id }) { session ->
                                ConversationRow(desk, session) { item = session }
                            }
                        }
                    }
                }
            }
        }
        if (desk.workspace != null && !seat.archived) {
            val continuing = seat.workspace?.let { seat.newDrafts.containsKey(it) } == true
            val action = if (continuing) "继续草稿" else "新会话"
            ExtendedFloatingActionButton(
                onClick = { desk.openDraft() },
                modifier = Modifier.align(Alignment.BottomEnd).padding(gutter).semantics {
                    contentDescription = action
                    if (!desk.canWrite) disabled()
                },
                icon = { Icon(if (continuing) Icons.Outlined.Edit else Icons.Outlined.Add, null) },
                text = { Text(action, Modifier.clearAndSetSemantics {}, style = type.titleMedium) },
                containerColor = if (desk.canWrite) ink.primary else ink.surfaceContainerHigh,
                contentColor = if (desk.canWrite) ink.onPrimary else ink.onSurfaceVariant, shape = shape.large,
            )
        }
    }
    item?.let { current -> SessionActions(desk, current) { item = null } }
}

@Composable
private fun ConversationRow(desk: Desktop, session: Session, options: () -> Unit) {
    val draft = desk.seat.drafts[Target(desk.workspace?.id.orEmpty(), session.id)]
    val name = desk.overview.models.find { it.id == session.modelId }?.name
    Row(
        Modifier.fillMaxWidth().clickable(enabled = !desk.locked, role = Role.Button) { desk.openChat(session.id) }
            .padding(start = gutter, end = 4.dp).heightIn(min = 74.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(vertical = 11.dp)) {
            Text(session.title, style = type.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(4.dp))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                if (session.running) {
                    CircularProgressIndicator(Modifier.size(13.dp), strokeWidth = 1.5.dp)
                    Label("生成中", color = ink.primary)
                }
                if (!draft.isNullOrEmpty() && !session.archived) Label("草稿", color = ink.primary)
                if (name != null) Label(name, Modifier.weight(1f, fill = false))
                Label(timestamp(session.updatedAt))
            }
        }
        Tool(Icons.Outlined.MoreHoriz, "会话操作", !desk.locked, ink.onSurfaceVariant, action = options)
    }
}
