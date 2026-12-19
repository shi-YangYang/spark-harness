package com.sparkharness.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.sparkharness.android.team.Counters
import com.sparkharness.android.team.UsageChannel
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.Hub

@Composable
internal fun UsageScreen(hub: Hub, desk: Desktop) {
    val choices = desk.seat
    val usage = desk.usage
    val report = usage.report
    Column(Modifier.fillMaxSize()) {
        val computer = hub.selectedLabel
        val detail = if (choices.days == 0) computer else computer?.let { "$it · 电脑本地时间" }
        Header("用量", detail, desk::back) {
            Tool(Icons.Outlined.Refresh, "刷新用量") { desk.refresh() }
        }
        if (desk.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        key(choices.days, choices.channel) {
            PagedColumn(desk, usage.position, usage.more, Modifier.fillMaxSize(), PaddingValues(vertical = 8.dp)) {
                item {
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = gutter).clip(shape.medium)
                            .background(ink.surfaceContainerLow).padding(4.dp),
                    ) {
                        for (channel in UsageChannel.entries) {
                            val chosen = channel == choices.channel
                            Box(
                                Modifier.weight(1f).clip(shape.small)
                                    .background(if (chosen) ink.primaryContainer else ink.surfaceContainerLow)
                                    .selectable(chosen, role = Role.Tab) { usage.choose(channel = channel) }
                                    .heightIn(min = 48.dp), contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    if (channel == UsageChannel.PERSONAL) "个人" else "好友任务",
                                    style = type.titleSmall, color = if (chosen) ink.primary else ink.onSurfaceVariant,
                                )
                            }
                        }
                    }
                    Row(
                        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = gutter, vertical = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        for ((days, label) in listOf(1 to "今天", 7 to "近 7 天", 30 to "近 30 天", 0 to "全部")) {
                            FilterChip(
                                choices.days == days, { usage.choose(days = days) }, { Text(label) },
                                modifier = Modifier.heightIn(min = 48.dp),
                            )
                        }
                    }
                }
                if (report != null && report.models.isEmpty() && report.totals.requests == 0L && report.totals.totalTokens == 0L) {
                    item {
                        if (report.partial > 0) {
                            Empty("用量读取不完整", "${report.partial} 条记录未能读取。", Icons.Outlined.BarChart)
                        } else Empty("此时段暂无用量", icon = Icons.Outlined.BarChart)
                    }
                } else if (report != null) {
                    item {
                        val stats = report.totals
                        Column(Modifier.fillMaxWidth().padding(horizontal = gutter, vertical = space)) {
                            Label("Token 总量 · ${number(stats.requests)} 次请求")
                            Text(number(stats.totalTokens), style = type.headlineLarge)
                            if (stats.totalTokens > 0) {
                                Row(Modifier.fillMaxWidth().padding(vertical = 14.dp).height(8.dp).clip(CircleShape)) {
                                    if (stats.inputTokens > 0) Box(Modifier.weight(stats.inputTokens.toFloat()).fillMaxHeight().background(ink.primary))
                                    if (stats.outputTokens > 0) Box(Modifier.weight(stats.outputTokens.toFloat()).fillMaxHeight().background(ink.tertiary))
                                }
                            }
                            Counts(stats)
                            if (report.partial > 0) {
                                Text("有 ${report.partial} 条记录未能读取。", style = type.bodySmall, color = ink.error)
                            }
                        }
                    }
                    item {
                        HorizontalDivider(Modifier.padding(vertical = space), color = ink.outlineVariant)
                        Text("模型明细", Modifier.padding(horizontal = gutter), style = type.titleMedium)
                    }
                    if (report.models.isEmpty()) item { Empty("暂无模型明细", icon = Icons.Outlined.BarChart) }
                    items(report.models) { item ->
                        var expanded by remember(item) { mutableStateOf(false) }
                        Column(
                            Modifier.fillMaxWidth().clickable(role = Role.Button) { expanded = !expanded }
                                .padding(horizontal = gutter, vertical = 14.dp),
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    item.label, Modifier.weight(1f), style = type.titleSmall,
                                    maxLines = if (expanded) 6 else 1, overflow = TextOverflow.Ellipsis,
                                )
                                Text(number(item.counters.totalTokens), style = type.titleSmall)
                                Icon(
                                    if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                                    if (expanded) "收起明细" else "展开明细", tint = ink.onSurfaceVariant,
                                )
                            }
                            Label("${number(item.counters.requests)} 次请求")
                            if (expanded) Counts(item.counters)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Counts(stats: Counters) {
    val rows = listOf(
        "输入合计" to stats.inputTokens, "未缓存输入" to stats.uncachedInputTokens,
        "缓存读取" to stats.cacheReadTokens, "缓存写入" to stats.cacheWriteTokens, "输出" to stats.outputTokens,
    )
    rows.forEachIndexed { index, (name, value) ->
        val tint = when (index) {
            0 -> ink.primary
            rows.lastIndex -> ink.tertiary
            else -> ink.onSurfaceVariant
        }
        Row(
            Modifier.fillMaxWidth().padding(vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (index == 0 || index == rows.lastIndex) Box(Modifier.size(8.dp).background(tint, CircleShape))
            else Spacer(Modifier.width(12.dp))
            Text(name, Modifier.weight(1f), color = tint, style = type.bodyMedium)
            Text(number(value), style = type.bodyMedium)
        }
    }
}
