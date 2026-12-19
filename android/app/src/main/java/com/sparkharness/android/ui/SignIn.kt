package com.sparkharness.android.ui

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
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
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.sparkharness.android.workbench.Auth
import com.sparkharness.android.workbench.Hub

@Composable
internal fun SignIn(hub: Hub) {
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val next = remember { FocusRequester() }
    var name by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var reveal by remember { mutableStateOf(false) }
    var validation by remember { mutableStateOf<String?>(null) }
    val enabled = hub.auth == Auth.SIGNED_OUT
    val waiting = hub.auth == Auth.DINGTALK
    val submit = {
        if (enabled) {
            validation = when {
                name.isBlank() -> "请输入团队账号。"
                password.isEmpty() -> "请输入密码。"
                password.length !in 8..256 -> "密码应为 8 到 256 位。"
                else -> null
            }
            if (validation == null) {
                focus.clearFocus()
                hub.login(name, password)
                password = ""
                reveal = false
            }
        }
    }
    BackHandler(waiting) { hub.logout() }
    Column(
        Modifier.widthIn(max = 460.dp).fillMaxSize().verticalScroll(rememberScrollState())
            .padding(horizontal = 28.dp, vertical = 24.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Flame(60.dp)
        Spacer(Modifier.height(16.dp))
        Text("Spark Harness", style = type.headlineLarge)
        Spacer(Modifier.height(6.dp))
        Text("用电脑上的团队账号登录", color = ink.onSurfaceVariant, style = type.bodyLarge)
        Spacer(Modifier.height(32.dp))
        if (waiting) {
            Empty("正在等待钉钉授权", "在浏览器完成登录后，请回到这里。", loading = true)
            OutlinedButton({ hub.logout() }, Modifier.fillMaxWidth().heightIn(min = 52.dp), shape = shape.medium) {
                Text("取消登录")
            }
        } else {
            OutlinedTextField(
                name, { name = it; validation = null }, Modifier.fillMaxWidth(), enabled = enabled,
                shape = shape.medium, label = { Text("团队账号") }, singleLine = true,
                leadingIcon = { Icon(Icons.Outlined.Person, null) },
                keyboardOptions = KeyboardOptions(
                    keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Next, autoCorrectEnabled = false,
                ),
                keyboardActions = KeyboardActions(onNext = { next.requestFocus() }),
            )
            Spacer(Modifier.height(space))
            OutlinedTextField(
                password, { password = it; validation = null },
                Modifier.fillMaxWidth().focusRequester(next), enabled = enabled,
                shape = shape.medium, label = { Text("密码") }, singleLine = true,
                leadingIcon = { Icon(Icons.Outlined.Lock, null) },
                trailingIcon = {
                    Tool(
                        if (reveal) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                        if (reveal) "隐藏密码" else "显示密码", enabled, tint = ink.onSurfaceVariant,
                    ) { reveal = !reveal }
                },
                visualTransformation = if (reveal) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(
                    keyboardType = KeyboardType.Password, imeAction = ImeAction.Done, autoCorrectEnabled = false,
                ),
                keyboardActions = KeyboardActions(onDone = { submit() }),
            )
            (validation ?: hub.hint)?.let { hint ->
                Text(
                    hint, Modifier.padding(top = space).semantics { liveRegion = LiveRegionMode.Polite },
                    color = ink.error, style = type.bodyMedium,
                )
            }
            Spacer(Modifier.height(24.dp))
            Primary(if (enabled) "登录" else "正在登录", enabled, loading = !enabled, click = submit)
            if (hub.methodsUnavailable) {
                TextButton(onClick = hub::retryMethods, modifier = Modifier.align(Alignment.CenterHorizontally)) {
                    Text("刷新登录方式")
                }
            } else if (hub.canDingTalk) {
                Spacer(Modifier.height(space))
                OutlinedButton(
                    onClick = {
                        focus.clearFocus()
                        password = ""
                        reveal = false
                        hub.dingTalk { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(it))) }
                    },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp), shape = shape.medium, enabled = enabled,
                ) { Text("钉钉登录", style = type.titleMedium) }
            }
        }
        Spacer(Modifier.height(32.dp))
        Text(hub.origin, Modifier.fillMaxWidth(), color = ink.onSurfaceVariant, style = type.bodySmall, textAlign = TextAlign.Center)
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
