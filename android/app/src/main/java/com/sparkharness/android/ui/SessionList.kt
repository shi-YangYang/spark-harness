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
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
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
    var item by remember(seat.workspace) { mutableStateOf<Session?>(null) }
    Column(Modifier.fillMaxSize()) {
        if (seat.searching) {
            SearchHeader(seat.search, "搜索标题或消息", desk.workspace, focusSearch, sessions::search, sessions::endSearch)
        } else WorkspaceHeader(hub, desk, open) {
            focusSearch = true
            seat.searching = true
        }
        SessionControls(desk)
        HorizontalDivider(color = ink.outlineVariant, thickness = .5.dp)
        if (desk.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        key(seat.workspace, seat.archived, sessions.query) {
            PagedColumn(
                desk, list.position, list.hasMore, Modifier.fillMaxWidth().weight(1f),
                contentPadding = PaddingValues(vertical = 8.dp),
            ) {
                if (desk.workspace == null) item { MissingWorkspace(desk, open) }
                else if (list.rows.isEmpty()) {
                    item {
                        Spacer(Modifier.height(30.dp))
                        when {
                            !list.loaded -> Unit
                            sessions.query != null -> Empty("没有匹配的会话", icon = Icons.Outlined.Search)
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
    item?.let { current -> SessionActions(desk, current) { item = null } }
}

@Composable
private fun SessionControls(desk: Desktop) {
    val workspace = desk.workspace ?: return
    val seat = desk.seat
    val pending = desk.toAttach
    Row(
        Modifier.fillMaxWidth().background(if (pending == null) ink.surface else ink.primaryContainer)
            .padding(start = 8.dp, end = space),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (pending == null) {
            SessionTabs(desk, Modifier.weight(1f))
        } else {
            Column(
                Modifier.weight(1f).padding(start = space, top = 6.dp, bottom = 6.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite },
            ) {
                Label("选择会话", color = ink.onPrimaryContainer)
                Text(
                    pending.path, style = type.bodySmall, color = ink.onPrimaryContainer,
                    maxLines = 1, overflow = TextOverflow.MiddleEllipsis,
                )
            }
            Tool(Icons.Outlined.Close, "关闭提示", tint = ink.onPrimaryContainer, size = 18.dp, action = desk::removePendingFile)
        }
        if (!seat.archived) {
            val continuing = seat.newDrafts.containsKey(workspace.id)
            val action = if (continuing) "继续草稿" else "新会话"
            Button(
                onClick = { desk.openDraft() }, enabled = desk.canWrite, shape = shape.medium,
                modifier = Modifier.padding(vertical = 4.dp).heightIn(min = 48.dp).semantics { contentDescription = action },
                contentPadding = PaddingValues(horizontal = space, vertical = 6.dp),
            ) {
                Icon(if (continuing) Icons.Outlined.Edit else Icons.Outlined.Add, null, Modifier.size(18.dp))
                Spacer(Modifier.width(4.dp))
                Text(action, Modifier.clearAndSetSemantics {}, style = type.labelLarge)
            }
        } else if (desk.sessions.list.loaded) {
            Label("${desk.sessions.list.total} 个会话", Modifier.padding(end = 8.dp))
        }
    }
}

@Composable
private fun SessionTabs(desk: Desktop, modifier: Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        listOf(false, true).forEach { archived ->
            val selected = desk.seat.archived == archived
            val label = if (archived) "已归档" else "最近会话"
            TextButton(
                onClick = { desk.sessions.archiveTab(archived) }, enabled = !desk.locked,
                modifier = Modifier.weight(label.length.toFloat(), fill = false),
                contentPadding = PaddingValues(8.dp),
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        label, textAlign = TextAlign.Center,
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
    }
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
                if (draft != null && !session.archived) Label("草稿", color = ink.primary)
                if (name != null) Label(name, Modifier.weight(1f, fill = false))
                Label(timestamp(session.updatedAt))
            }
        }
        Tool(Icons.Outlined.MoreHoriz, "会话操作", !desk.locked, ink.onSurfaceVariant, action = options)
    }
}
