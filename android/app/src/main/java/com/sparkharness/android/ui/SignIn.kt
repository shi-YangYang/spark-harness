package com.sparkharness.android.ui

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.sparkharness.android.workbench.Auth
import com.sparkharness.android.workbench.Hub
import com.sparkharness.android.workbench.LoginName

@Composable
internal fun SignIn(hub: Hub) {
    // SparkApp already excludes the system bars and keyboard from these bounds.
    BoxWithConstraints(Modifier.widthIn(max = 448.dp).fillMaxSize()) {
        SignInForm(hub, maxWidth < 280.dp, maxHeight)
    }
}

@Composable
private fun SignInForm(hub: Hub, narrow: Boolean, height: Dp) {
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val next = remember { FocusRequester() }
    var password by remember { mutableStateOf("") }
    var reveal by remember { mutableStateOf(false) }
    var validation by remember { mutableStateOf<String?>(null) }
    val enabled = hub.auth == Auth.SIGNED_OUT
    val waiting = hub.auth == Auth.DINGTALK
    val submit = {
        if (enabled) {
            validation = when {
                hub.loginName.text.isBlank() -> "请输入账号。"
                password.isEmpty() -> "请输入密码。"
                password.length !in 8..256 -> "密码应为 8 到 256 位。"
                else -> null
            }
            if (validation == null) {
                focus.clearFocus()
                hub.login(hub.loginName.text, password)
                password = ""
                reveal = false
            }
        }
    }
    BackHandler(waiting) { hub.logout() }
    val keyboard = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    val tiny = narrow || height < 420.dp
    val compact = height < 520.dp || keyboard
    val gap = if (tiny) 6.dp else space
    val inset = if (tiny) 4.dp else if (compact) 12.dp else null
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState())
            .padding(horizontal = if (narrow) 14.dp else 28.dp)
            .padding(top = inset ?: 28.dp, bottom = inset ?: 64.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        if (tiny && !keyboard) {
            Box(Modifier.semantics { contentDescription = "Spark Harness"; heading() }) { Flame(28.dp) }
            Spacer(Modifier.height(gap))
        } else if (!tiny) {
            Flame(if (compact) 40.dp else 72.dp)
            Spacer(Modifier.height(if (compact) 8.dp else 16.dp))
            Text(
                "Spark Harness", Modifier.semantics { heading() },
                style = type.headlineSmall, textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(if (compact) 16.dp else 32.dp))
        }
        if (waiting) {
            Empty("正在等待钉钉授权", "在浏览器完成登录后，请回到这里。", loading = true)
            OutlinedButton({ hub.logout() }, Modifier.fillMaxWidth().heightIn(min = 52.dp), shape = shape.medium) {
                Text("取消登录")
            }
        } else {
            val fields = OutlinedTextFieldDefaults.colors(
                unfocusedBorderColor = ink.outlineVariant, focusedBorderColor = ink.outline,
                focusedLabelColor = ink.onSurface, unfocusedContainerColor = ink.surfaceContainerLow,
                focusedContainerColor = ink.surface, disabledBorderColor = ink.outlineVariant,
            )
            val name = hub.loginName
            var composition by remember(enabled) { mutableStateOf<TextRange?>(null) }
            OutlinedTextField(
                value = TextFieldValue(name.text, TextRange(name.selectionStart, name.selectionEnd), composition),
                onValueChange = {
                    if (it.text != hub.loginName.text) validation = null
                    hub.editLoginName(LoginName(it.text, it.selection.start, it.selection.end))
                    composition = it.composition
                },
                modifier = Modifier.fillMaxWidth(), enabled = enabled,
                shape = shape.medium, colors = fields, label = { Text("账号") }, singleLine = true,
                leadingIcon = if (narrow) null else { { Icon(Icons.Outlined.PersonOutline, null, Modifier.size(21.dp)) } },
                keyboardOptions = KeyboardOptions(
                    keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Next, autoCorrectEnabled = false,
                ),
                keyboardActions = KeyboardActions(onNext = { next.requestFocus() }),
            )
            Spacer(Modifier.height(gap))
            OutlinedTextField(
                password, { password = it; validation = null },
                Modifier.fillMaxWidth().focusRequester(next), enabled = enabled,
                shape = shape.medium, colors = fields, label = { Text("密码") }, singleLine = true,
                leadingIcon = if (narrow) null else { { Icon(Icons.Outlined.Lock, null, Modifier.size(20.dp)) } },
                trailingIcon = {
                    Tool(
                        if (reveal) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                        if (reveal) "隐藏密码" else "显示密码", enabled, tint = ink.onSurfaceVariant, size = 20.dp,
                    ) { reveal = !reveal }
                },
                visualTransformation = if (reveal) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(
                    keyboardType = KeyboardType.Password, imeAction = ImeAction.Done, autoCorrectEnabled = false,
                ),
                keyboardActions = KeyboardActions(onDone = { submit() }),
            )
            val error = validation ?: hub.hint
            error?.let { hint ->
                Text(
                    hint, Modifier.fillMaxWidth().padding(top = gap).semantics { liveRegion = LiveRegionMode.Polite },
                    color = ink.error, style = type.bodyMedium,
                )
            }
            Spacer(Modifier.height(if (tiny) 10.dp else if (compact) 16.dp else 24.dp))
            Primary(if (enabled) "登录" else "正在登录", enabled, loading = !enabled, click = submit)
            if (hub.canDingTalk) {
                Spacer(Modifier.height(gap))
                OutlinedButton(
                    onClick = {
                        focus.clearFocus()
                        password = ""
                        reveal = false
                        hub.dingTalk { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(it))) }
                    },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp), shape = shape.medium, enabled = enabled,
                    border = BorderStroke(1.dp, ink.outlineVariant),
                ) { Text("钉钉登录", style = type.titleMedium) }
            } else if (enabled && error == null) {
                hub.methodsHint?.let { hint ->
                    Text(
                        hint, Modifier.padding(top = gap).semantics { liveRegion = LiveRegionMode.Polite },
                        color = ink.onSurfaceVariant, style = type.bodySmall, textAlign = TextAlign.Center,
                    )
                }
            }
        }
    }
}

@Composable
internal fun Opening(hub: Hub) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(gutter),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
    ) {
        if (hub.auth == Auth.RETRY) {
            Empty("暂时无法恢复登录", hub.hint, Icons.Outlined.CloudOff)
            Primary("重试") { hub.restore() }
            TextButton({ hub.logout() }) { Text("退出登录") }
        } else {
            Flame(62.dp)
            Spacer(Modifier.height(22.dp))
            Text(if (hub.auth == Auth.EXIT) "正在退出…" else "正在恢复登录…", style = type.bodyMedium, color = ink.onSurfaceVariant)
        }
    }
}
