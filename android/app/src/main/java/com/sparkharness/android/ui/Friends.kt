package com.sparkharness.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.sparkharness.android.team.Friend
import com.sparkharness.android.team.FriendKind
import com.sparkharness.android.workbench.Agent
import com.sparkharness.android.workbench.Desktop

@Composable
internal fun FriendsScreen(desk: Desktop) {
    val list = desk.people.list
    Column(Modifier.fillMaxSize()) {
        Header("好友 Agent") {
            Tool(Icons.Outlined.Refresh, "刷新好友") { desk.refresh() }
        }
        Text(
            "向好友的 AI 提问，消息由团队服务保存。",
            Modifier.padding(start = gutter, end = gutter, bottom = 14.dp), color = ink.onSurfaceVariant, style = type.bodySmall,
        )
        HorizontalDivider(thickness = .5.dp, color = ink.outlineVariant)
        if (desk.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = 8.dp)) {
            if (list.loaded && list.rows.isEmpty()) {
                item { Empty("还没有好友", "在电脑版「团队/好友」中添加好友。", Icons.Outlined.PeopleAlt) }
            }
            items(list.rows, key = { it.id }) { friend ->
                FriendRow(friend, desk.seat.friendDrafts[friend.id]) { desk.openAgent(friend) }
            }
            if (list.hasMore) item { More(desk) }
        }
    }
}

@Composable
private fun FriendRow(friend: Friend, draft: String?, click: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = click)
            .padding(horizontal = gutter, vertical = 13.dp),
        horizontalArrangement = Arrangement.spacedBy(space), verticalAlignment = Alignment.CenterVertically,
    ) {
        Surface(
            Modifier.size(46.dp), color = if (friend.canAsk) ink.primaryContainer else ink.surfaceContainer,
            shape = CircleShape,
        ) {
            Box(contentAlignment = Alignment.Center) {
                Text(
                    friend.name.substring(0, friend.name.offsetByCodePoints(0, 1)), style = type.titleLarge,
                    color = if (friend.canAsk) ink.onPrimaryContainer else ink.onSurfaceVariant,
                )
            }
        }
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(friend.name, Modifier.weight(1f, fill = false), style = type.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Label("@${friend.handle}", Modifier.weight(1f, fill = false))
            }
            val last = friend.last
            val subtitle = when {
                !friend.canAsk -> "对方尚未授权"
                !draft.isNullOrEmpty() -> "草稿 · $draft"
                last == null -> "可以向 Agent 提问"
                else -> last.text + if (last.truncated) "…" else ""
            }
            Label(subtitle)
        }
        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            friend.last?.let { Label(timestamp(it.createdAt)) }
            if (friend.unread > 0) {
                Badge(
                    containerColor = ink.primary,
                    modifier = Modifier.semantics { contentDescription = "${friend.unread} 条未读消息" },
                ) { Text(if (friend.unread > 99) "99+" else friend.unread.toString()) }
            }
        }
    }
}

@Composable
internal fun AgentScreen(desk: Desktop, agent: Agent, compact: Boolean) {
    val friend = agent.friend
    val agentName = friend?.let { "${it.name}的 Agent" } ?: "好友 Agent"
    Column(Modifier.fillMaxSize()) {
        Header(
            agentName,
            if (compact) null else friend?.let { "@${it.handle} · Agent 聊天" }, desk::back,
        ) {
            Tool(Icons.Outlined.Refresh, "刷新聊天", !desk.locked) { desk.refresh() }
        }
        HorizontalDivider(color = ink.outlineVariant, thickness = .5.dp)
        val rows = remember(agent.log.rows, friend?.name) {
            val history = agent.log.rows.associateBy { it.id }
            agent.log.rows.map { message ->
                val ask = message.kind == FriendKind.ASK
                val name = when {
                    ask && message.mine -> "我"
                    ask -> friend?.name
                    message.mine -> "我的 Agent"
                    else -> agentName
                }
                val question = message.replyTo?.let { history[it]?.text }
                Line(
                    message.id, message.text, ask, "$name · ${timestamp(message.createdAt)}", message.truncated,
                    reference = question?.let { "回复：$it" },
                )
            }
        }
        TranscriptView(
            desk, rows, agent.log.hasEarlier, agent.log.loaded, viewed = agent::viewed,
            empty = {
                if (!compact) Empty("还没有消息", if (friend?.canAsk == true) "向对方的 Agent 提问。" else null)
            },
            tail = {
                if (agent.waiting && agent.authorized) Label("等待对方 Agent 回复", Modifier.padding(vertical = 6.dp))
            },
        )
        when {
            friend == null -> Unit
            !friend.canAsk -> Banner("对方尚未授权。请让对方在电脑的「聊天设置」中允许你访问 Agent。", false)
            agent.authorized -> Composer(
                agent.draft, agent::edit, desk.canWrite, agent.canSend, compact,
                placeholder = "向 Agent 提问", send = agent::send,
            )
        }
    }
}
