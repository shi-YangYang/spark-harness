package com.sparkharness.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.Work
import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

@Composable
internal fun Tool(
    icon: ImageVector, name: String, enabled: Boolean = true, tint: Color = ink.onSurface,
    size: Dp = 23.dp, action: () -> Unit,
) {
    IconButton(onClick = action, enabled = enabled, modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)) {
        Icon(icon, name, Modifier.size(size), tint = if (enabled) tint else tint.copy(alpha = .38f))
    }
}

@Composable
internal fun Label(text: String, modifier: Modifier = Modifier, color: Color = ink.onSurfaceVariant, lines: Int = 1) {
    Text(text, modifier, color, style = type.bodySmall, maxLines = lines, overflow = TextOverflow.Ellipsis)
}

@Composable
internal fun Heading(title: String, modifier: Modifier = Modifier) {
    Text(title, modifier, color = ink.onSurface, style = type.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
internal fun Dot() {
    Box(Modifier.size(7.dp).background(ink.tertiary, CircleShape))
}

@Composable
internal fun Header(
    title: String, subtitle: String? = null, back: (() -> Unit)? = null, subtitleLines: Int = 1,
    actions: @Composable RowScope.() -> Unit = {},
) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(start = if (back == null) gutter else 4.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (back != null) Tool(Icons.AutoMirrored.Outlined.ArrowBack, "返回", action = back)
        Column(Modifier.weight(1f).padding(vertical = 4.dp)) {
            Heading(title)
            if (!subtitle.isNullOrBlank()) Label(subtitle, lines = subtitleLines)
        }
        actions()
    }
}

@Composable
internal fun Primary(
    label: String, enabled: Boolean = true, loading: Boolean = false,
    modifier: Modifier = Modifier.fillMaxWidth(), contentPadding: PaddingValues = ButtonDefaults.ContentPadding,
    click: () -> Unit,
) {
    Button(
        onClick = click, modifier = modifier.heightIn(min = 52.dp), shape = shape.medium,
        enabled = enabled && !loading, contentPadding = contentPadding,
    ) {
        if (loading) {
            CircularProgressIndicator(Modifier.size(18.dp), color = LocalContentColor.current, strokeWidth = 2.dp)
            Spacer(Modifier.width(space))
        }
        Text(label, style = type.titleMedium)
    }
}

@Composable
internal fun RowAction(
    title: String, icon: ImageVector? = null, detail: String? = null, enabled: Boolean = true,
    tint: Color = ink.onSurface, trailing: @Composable RowScope.() -> Unit = {}, click: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = click)
            .heightIn(min = 54.dp).padding(horizontal = gutter, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        val color = if (enabled) tint else ink.onSurfaceVariant
        if (icon != null) Icon(icon, null, Modifier.size(22.dp), tint = color)
        Column(Modifier.weight(1f)) {
            Text(title, style = type.bodyLarge, color = color)
            if (!detail.isNullOrBlank()) Text(detail, color = ink.onSurfaceVariant, style = type.bodySmall)
        }
        trailing()
    }
}

@Composable
internal fun PickerSearch(
    subject: String, query: String, edit: (String) -> Unit,
    compact: Boolean, enabled: Boolean, refresh: () -> Unit,
) {
    val focus = LocalFocusManager.current
    Row(
        Modifier.fillMaxWidth().padding(
            start = gutter, end = 6.dp, top = 4.dp, bottom = if (compact) 4.dp else space,
        ),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OutlinedTextField(
            value = query, onValueChange = edit, singleLine = true,
            modifier = Modifier.weight(1f), shape = shape.medium,
            placeholder = { Text("搜索${subject}名称") },
            leadingIcon = { Icon(Icons.Outlined.Search, null) },
            trailingIcon = if (query.isEmpty()) null else {
                { Tool(Icons.Outlined.Close, "清空搜索") { edit("") } }
            },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
        )
        Tool(Icons.Outlined.Refresh, "刷新$subject", enabled, action = refresh)
    }
}

/** The sheet window already reserves space for the keyboard and system bars. */
internal class SheetLayout(height: Dp, fontScale: Float, keyboard: Boolean, footer: Boolean) {
    private val scale = fontScale.coerceAtLeast(1f)
    val compact = height < 320.dp * scale
    private val heading = maxOf(48.dp, 28.dp * scale)
    private val actions = if (footer) maxOf(52.dp, 24.dp * scale + 16.dp) + 8.dp else 0.dp
    private val field = 25.dp * scale + 48.dp
    val inputOnly = keyboard && height < heading + actions + field
    val fieldLimit = if (inputOnly) height else maxOf(field, height - heading - actions)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun Sheet(
    title: String, dismiss: () -> Unit,
    footer: (@Composable ColumnScope.() -> Unit)? = null,
    scrollContent: Boolean = true,
    hasInput: Boolean = false,
    content: @Composable ColumnScope.(SheetLayout) -> Unit,
) {
    val shortWindow = with(LocalDensity.current) {
        LocalWindowInfo.current.containerSize.height.toDp() < 360.dp * fontScale.coerceAtLeast(1f)
    }
    ModalBottomSheet(
        onDismissRequest = dismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = ink.surface, contentColor = ink.onSurface,
        dragHandle = if (shortWindow) null else { { BottomSheetDefaults.DragHandle() } },
    ) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val density = LocalDensity.current
            val keyboard = hasInput && WindowInsets.ime.getBottom(density) > 0
            val layout = SheetLayout(maxHeight, density.fontScale, keyboard, footer != null)
            Column {
                if (!layout.inputOnly) {
                    Row(
                        Modifier.fillMaxWidth().padding(start = gutter, end = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Heading(title, Modifier.weight(1f))
                        Tool(Icons.Outlined.Close, "关闭", action = dismiss)
                    }
                }
                val scroll = if (scrollContent) Modifier.verticalScroll(rememberScrollState()) else Modifier
                Column(
                    Modifier.fillMaxWidth().weight(1f, fill = false).then(scroll)
                        .padding(bottom = if (layout.compact) 0.dp else space),
                ) { content(layout) }
                if (footer != null && !layout.inputOnly) {
                    val padding = if (layout.compact) 4.dp else 10.dp
                    Column(Modifier.fillMaxWidth().padding(horizontal = gutter, vertical = padding)) {
                        footer()
                    }
                }
            }
        }
    }
}

@Composable
internal fun Confirmation(title: String, detail: String, confirm: String, dismiss: () -> Unit, accept: () -> Unit) {
    AlertDialog(
        onDismissRequest = dismiss, containerColor = ink.surface, title = { Text(title, style = type.titleLarge) },
        text = { Text(detail, style = type.bodyMedium, modifier = Modifier.verticalScroll(rememberScrollState())) },
        dismissButton = { TextButton(onClick = dismiss) { Text("取消") } },
        confirmButton = { TextButton(onClick = accept) { Text(confirm) } },
    )
}

@Composable
internal fun Banner(
    message: String, error: Boolean = true, button: String? = null, action: (() -> Unit)? = null,
    dismiss: (() -> Unit)? = null,
) {
    Row(
        Modifier.fillMaxWidth().background(if (error) ink.errorContainer else ink.primaryContainer)
            .padding(start = gutter, end = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val tint = if (error) ink.onErrorContainer else ink.onPrimaryContainer
        Text(message, Modifier.weight(1f).padding(vertical = 10.dp), color = tint, style = type.bodySmall)
        if (button != null && action != null) TextButton(onClick = action) { Text(button, color = tint) }
        if (dismiss != null) Tool(Icons.Outlined.Close, "关闭提示", tint = tint, size = 18.dp, action = dismiss)
    }
}

@Composable
internal fun Empty(
    title: String, detail: String? = null, icon: ImageVector? = null, loading: Boolean = false,
    button: String? = null, buttonEnabled: Boolean = true, action: (() -> Unit)? = null,
) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 28.dp, vertical = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (loading) CircularProgressIndicator(Modifier.size(26.dp), strokeWidth = 2.dp)
        else if (icon == null) Flame(46.dp) else Icon(icon, null, Modifier.size(34.dp), tint = ink.primary)
        Text(title, style = type.titleMedium, textAlign = TextAlign.Center)
        if (detail != null) Text(detail, style = type.bodyMedium, color = ink.onSurfaceVariant, textAlign = TextAlign.Center)
        if (button != null && action != null) TextButton(onClick = action, enabled = buttonEnabled) { Text(button) }
    }
}

@Composable
internal fun More(desk: Desktop, label: String = "加载更多", load: () -> Unit = { desk.refresh(Work.MORE) }) {
    Box(Modifier.fillMaxWidth().padding(vertical = 6.dp), contentAlignment = Alignment.Center) {
        TextButton(onClick = load, enabled = desk.work == null || desk.work == Work.POLL) {
            Text(if (desk.work == Work.MORE) "正在加载…" else label)
        }
    }
}

internal fun number(n: Long): String = NumberFormat.getIntegerInstance(Locale.CHINA).format(n)
internal fun timestamp(time: Long): String {
    val value = Instant.ofEpochMilli(time).atZone(ZoneId.systemDefault())
    val today = LocalDate.now()
    return when (value.toLocalDate()) {
        today -> value.format(DateTimeFormatter.ofPattern("HH:mm"))
        today.minusDays(1) -> "昨天"
        else -> value.format(DateTimeFormatter.ofPattern(if (value.year == today.year) "M月d日" else "yyyy/M/d"))
    }
}
