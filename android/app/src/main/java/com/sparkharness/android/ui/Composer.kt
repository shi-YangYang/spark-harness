package com.sparkharness.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ArrowUpward
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

@Composable
internal fun Composer(
    draft: String,
    edit: (String) -> Unit,
    canEdit: Boolean,
    canSend: Boolean,
    compact: Boolean,
    placeholder: String = "输入消息",
    attach: (() -> Unit)? = null,
    stop: (() -> Unit)? = null,
    send: () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    Surface(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = if (compact) 3.dp else 9.dp),
        color = ink.surfaceContainerLowest, shape = shape.extraLarge,
        border = BorderStroke(1.dp, if (focused) ink.primary else ink.outlineVariant),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(4.dp), verticalAlignment = Alignment.Bottom,
        ) {
            if (attach != null) Tool(Icons.Outlined.Add, "添加附件", canEdit, action = attach)
            else Spacer(Modifier.width(14.dp))
            BasicTextField(
                value = draft, onValueChange = edit, readOnly = !canEdit,
                modifier = Modifier.weight(1f).semantics { contentDescription = placeholder },
                interactionSource = interaction, textStyle = type.bodyLarge.copy(color = ink.onSurface),
                maxLines = if (compact) 2 else 5, cursorBrush = SolidColor(ink.primary),
                decorationBox = { field ->
                    Box(
                        Modifier.heightIn(min = 48.dp).fillMaxWidth().padding(end = 6.dp, top = 9.dp, bottom = 9.dp),
                        contentAlignment = Alignment.CenterStart,
                    ) {
                        if (draft.isEmpty()) Text(placeholder, color = ink.onSurfaceVariant, style = type.bodyLarge)
                        field()
                    }
                },
            )
            MessageAction(if (stop != null) canEdit else canSend, stop, send)
        }
    }
}


@Composable
internal fun MessageAction(enabled: Boolean, stop: (() -> Unit)? = null, send: () -> Unit) {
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
