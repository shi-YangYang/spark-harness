package com.sparkharness.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.sparkharness.android.workbench.Desktop
import com.sparkharness.android.workbench.FirstMessage
import com.sparkharness.android.workbench.ImportKind

private enum class DraftMenu { MODEL, PRESET, ATTACH }

@Composable
internal fun DraftScreen(desk: Desktop, first: FirstMessage, pick: (ImportKind) -> Unit) {
    val ticket = desk.seat.picking
    LaunchedEffect(ticket?.result) { if (ticket != null) first.insert(ticket) }
    val focus = remember { FocusRequester() }
    val manager = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val visible = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    var menu by remember { mutableStateOf<DraftMenu?>(null) }
    var resumeTyping by remember { mutableStateOf(first.focusOnOpen) }
    val open: (DraftMenu) -> Unit = {
        resumeTyping = visible
        manager.clearFocus()
        menu = it
    }
    val dismiss: () -> Unit = { menu = null }
    LaunchedEffect(menu) {
        if (menu == null && resumeTyping && first.editable) {
            focus.requestFocus()
            keyboard?.show()
            resumeTyping = false
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val attachment = first.attachment
        val extra = if (attachment == null) 0.dp else 68.dp
        val scale = LocalDensity.current.fontScale.coerceAtLeast(1f)
        val compact = maxHeight < (262.dp + extra) * scale
        // Fit the editor between the choices and IME. Only very short windows
        // need to scroll the header; keep the input and send action together.
        val height = maxOf(maxHeight, (186.dp + extra) * scale)
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState(), reverseScrolling = true).height(height),
        ) {
            Header("新会话", desk.workspace?.label, desk::back) {
                if (first.draft.length > 12_000) Label("${first.draft.length} / 16384", Modifier.padding(end = space))
            }
            val enabled = first.editable && !desk.loading
            Row(Modifier.fillMaxWidth().padding(horizontal = space), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Choice(
                    Icons.Outlined.Tune, "切换模型", first.model?.name ?: if (desk.loading) "读取中…" else "选择模型",
                    enabled, Modifier.weight(1f),
                ) { open(DraftMenu.MODEL) }
                Choice(
                    Icons.Outlined.Layers, "选择预设",
                    if (first.defaultPreset) "默认预设" else first.preset?.name ?: "重选预设",
                    enabled, Modifier.weight(1f),
                ) { open(DraftMenu.PRESET) }
            }
            if (desk.loading || first.importing) LinearProgressIndicator(Modifier.fillMaxWidth())
            DraftPanel(first, focus, compact, enabled, Modifier.weight(1f)) { open(DraftMenu.ATTACH) }
        }
    }
    when (menu) {
        DraftMenu.MODEL -> ModelPicker(desk, first.model?.id, dismiss, first::selectModel)
        DraftMenu.PRESET -> PresetPicker(desk, first, dismiss)
        DraftMenu.ATTACH -> AttachmentPicker(desk, first, dismiss, pick)
        null -> Unit
    }
}

@Composable
private fun Choice(
    icon: ImageVector, action: String, value: String, enabled: Boolean, modifier: Modifier, click: () -> Unit,
) {
    Row(
        modifier.heightIn(min = 48.dp).clip(shape.medium).clickable(enabled, role = Role.Button, onClick = click)
            .semantics { contentDescription = action }.padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Icon(icon, null, Modifier.size(17.dp), tint = if (enabled) ink.primary else ink.onSurfaceVariant)
        Text(
            value, Modifier.weight(1f, fill = false), style = type.labelMedium, color = ink.onSurfaceVariant,
            maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
        Icon(Icons.Outlined.ExpandMore, null, Modifier.size(18.dp), tint = ink.onSurfaceVariant)
    }
}

@Composable
private fun DraftPanel(
    first: FirstMessage, focus: FocusRequester, compact: Boolean, enabled: Boolean, modifier: Modifier, attach: () -> Unit,
) {
    val source = remember { MutableInteractionSource() }
    val focused by source.collectIsFocusedAsState()
    val file = first.attachment
    Surface(
        modifier = modifier.fillMaxWidth().padding(horizontal = space, vertical = 6.dp),
        color = ink.surfaceContainerLowest, shape = shape.large,
        border = BorderStroke(1.dp, if (focused) ink.primary else ink.outlineVariant),
    ) {
        Column(Modifier.padding(5.dp)) {
            Row(Modifier.weight(1f).fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
                if (compact && file == null) Tool(Icons.Outlined.Add, "添加附件", enabled, action = attach)
                val text = first.draft
                // Resume or append imported text with the cursor at the end. Selection
                // and IME composition stay local, outside the saved instance state.
                var field by remember { mutableStateOf(TextFieldValue(text, TextRange(text.length))) }
                BasicTextField(
                    value = if (field.text == text) field else TextFieldValue(text, TextRange(text.length)),
                    onValueChange = {
                        if (it.text != first.draft) first.edit(it.text)
                        if (it.text == first.draft) field = it
                    },
                    readOnly = !first.editable,
                    modifier = Modifier.weight(1f).fillMaxHeight().focusRequester(focus)
                        .semantics { contentDescription = "输入消息" },
                    interactionSource = source, textStyle = type.bodyLarge.copy(color = ink.onSurface),
                    cursorBrush = SolidColor(ink.primary),
                    decorationBox = { input ->
                        Box(Modifier.fillMaxSize().padding(horizontal = space, vertical = 8.dp)) {
                            if (text.isEmpty()) Text("输入消息", color = ink.onSurfaceVariant, style = type.bodyLarge)
                            input()
                        }
                    },
                )
                if (compact) MessageAction(first.canSend, send = first::send)
            }
            if (file != null) AttachmentRow(first, file)
            if (!compact) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    if (file == null) Tool(Icons.Outlined.Add, "添加附件", enabled, action = attach)
                    Spacer(Modifier.weight(1f))
                    MessageAction(first.canSend, send = first::send)
                }
            }
        }
    }
}
