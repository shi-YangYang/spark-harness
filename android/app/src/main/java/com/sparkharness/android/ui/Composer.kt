package com.sparkharness.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ArrowUpward
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Stop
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@Composable
internal fun Composer(
    draft: () -> String,
    edit: (String) -> Unit,
    canEdit: Boolean,
    canSend: Boolean,
    layout: EditorLayout,
    placeholder: String = "输入消息",
    attach: (() -> Unit)? = null,
    canAttach: Boolean = canEdit,
    stop: (() -> Unit)? = null,
    focus: FocusRequester? = null,
    details: @Composable () -> Unit = {},
    options: (@Composable RowScope.() -> Unit)? = null,
    send: () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    val inline = layout.singleRow || options == null
    val inset = if (layout.compact || layout.singleRow) 3.dp else 8.dp
    val lines = layout.lines
    val textStyle = type.bodyLarge.copy(color = ink.onSurface)
    // Constrain only the scrolling text, not the touch target or multiline input.
    val viewport = if (layout.singleRow) {
        Modifier.heightIn(max = with(LocalDensity.current) { textStyle.lineHeight.toDp() })
    } else Modifier
    val add: @Composable () -> Unit = {
        if (attach != null) Tool(Icons.Outlined.Add, "添加附件", canAttach, action = attach)
    }
    val action: @Composable () -> Unit = { MessageAction(if (stop != null) canEdit else canSend, stop, send) }
    EditorNotice(layout.singleRow, notice = details) {
        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = space, vertical = inset),
            color = ink.surfaceContainerLowest, shape = if (inline) shape.extraLarge else shape.large,
            border = BorderStroke(1.dp, if (focused) ink.primary else ink.outlineVariant),
        ) {
            // Keep one field mounted as the keyboard changes the available height.
            Box(Modifier.padding(4.dp)) {
                Row(
                    Modifier.fillMaxWidth().padding(bottom = if (inline) 0.dp else 48.dp),
                    verticalAlignment = Alignment.Bottom,
                ) {
                    if (inline) add()
                    val text = draft()
                    // Restore or append at the end. Keep selection and IME composition local.
                    var field by remember { mutableStateOf(TextFieldValue(text, TextRange(text.length))) }
                    BasicTextField(
                        value = if (field.text == text) field else TextFieldValue(text, TextRange(text.length)),
                        onValueChange = {
                            if (it.text != draft()) edit(it.text)
                            if (it.text == draft()) field = it
                        },
                        readOnly = !canEdit,
                        modifier = Modifier.weight(1f).then(if (focus == null) Modifier else Modifier.focusRequester(focus))
                            .semantics { contentDescription = placeholder },
                        interactionSource = interaction, textStyle = textStyle,
                        minLines = lines.first, maxLines = lines.last, cursorBrush = SolidColor(ink.primary),
                        decorationBox = { input ->
                            Box(
                                Modifier.heightIn(min = 48.dp).fillMaxWidth().padding(
                                    start = if (inline && attach != null) 0.dp else space,
                                    end = if (inline) 6.dp else space, top = 9.dp, bottom = 9.dp,
                                ).then(viewport),
                                contentAlignment = if (lines.first == 1) Alignment.CenterStart else Alignment.TopStart,
                            ) {
                                if (text.isEmpty()) Text(placeholder, color = ink.onSurfaceVariant, style = type.bodyLarge)
                                input()
                            }
                        },
                    )
                    if (inline) action()
                }
                if (options != null && !inline) {
                    Row(Modifier.align(Alignment.BottomCenter).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        add()
                        options()
                        action()
                    }
                }
            }
        }
    }
}

@Composable
internal fun ComposerChoice(
    icon: ImageVector, action: String, value: String, enabled: Boolean, modifier: Modifier,
    narrow: Boolean = false, click: () -> Unit,
) {
    Row(
        modifier.heightIn(min = 48.dp).clip(shape.medium).clickable(enabled, role = Role.Button, onClick = click)
            .semantics { contentDescription = action }.padding(horizontal = if (narrow) 2.dp else 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Icon(icon, null, Modifier.size(17.dp), tint = if (enabled) ink.primary else ink.onSurfaceVariant)
        Text(
            value, Modifier.weight(1f, fill = false), style = type.labelMedium, color = ink.onSurfaceVariant,
            maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
        if (!narrow && enabled) Icon(Icons.Outlined.ExpandMore, null, Modifier.size(18.dp), tint = ink.onSurfaceVariant)
    }
}

@Composable
private fun MessageAction(enabled: Boolean, stop: (() -> Unit)?, send: () -> Unit) {
    val focus = LocalFocusManager.current
    FilledIconButton(
        onClick = {
            if (stop != null) stop() else {
                focus.clearFocus()
                send()
            }
        },
        enabled = enabled,
        modifier = Modifier.size(48.dp), shape = CircleShape,
        colors = IconButtonDefaults.filledIconButtonColors(
            containerColor = if (stop != null) ink.onSurface else ink.primary,
            contentColor = if (stop != null) ink.surface else ink.onPrimary,
            disabledContainerColor = ink.surfaceContainer, disabledContentColor = ink.onSurfaceVariant,
        ),
    ) {
        if (stop != null) Icon(Icons.Outlined.Stop, "停止生成")
        else Icon(Icons.Outlined.ArrowUpward, "发送")
    }
}
