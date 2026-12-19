package com.sparkharness.android.team

import com.google.gson.JsonObject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.security.MessageDigest
import java.security.SecureRandom

private const val PROVIDER = "https://login.dingtalk.com/oauth2/auth"
private val identifier = Regex("[a-zA-Z0-9._~-]{1,128}")

// Build the provider URL again from validated values instead of opening a relay-provided URL.
private fun browserUrl(origin: String, address: String, state: String): String {
    fun invalid(): Nothing = fail(Problem.DINGTALK_REDIRECT)
    if (!origin.startsWith("https://") || !address.startsWith(PROVIDER + "?")) invalid()
    val url = address.toHttpUrlOrNull() ?: invalid()
    if (url.fragment != null || url.querySize != 7) invalid()
    val fields = linkedMapOf(
        "client_id" to (url.queryParameter("client_id")?.takeIf(identifier::matches) ?: invalid()),
        "redirect_uri" to origin + "/v1/auth/dingtalk/callback",
        "response_type" to "code",
        "scope" to "openid corpid",
        "prompt" to "consent",
        "corpId" to (url.queryParameter("corpId")?.takeIf(identifier::matches) ?: invalid()),
        "state" to state,
    )
    val builder = PROVIDER.toHttpUrl().newBuilder()
    for ((name, value) in fields) {
        if (url.queryParameterValues(name) != listOf(value)) invalid()
        builder.addQueryParameter(name, value)
    }
    return builder.build().toString()
}

internal suspend fun TeamHttp.dingTalk(openBrowser: suspend (String) -> Unit): JsonObject {
    val verifier = ByteArray(32).also(SecureRandom()::nextBytes).base64Url()
    val challenge = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()).base64Url()
    var transaction: String? = null
    try {
        // Bind and close in one ownership scope, including cancellation during start.
        val listener = CallbackListener()
        val ticket = listener.use {
            val port = withContext(Dispatchers.IO) { listener.bind() }
            val start = request(Route.START, json {
                addProperty("port", port)
                addProperty("challenge", challenge)
            })
            val (state, url, expiresAt) = start.read {
                Triple(opaque("state"), text("url", 1, 2048), long("expiresAt", 1))
            }
            transaction = state
            val destination = browserUrl(origin, url, state)
            val remaining = minOf(expiresAt - System.currentTimeMillis(), 300_000)
            withTimeoutOrNull(remaining) {
                coroutineScope {
                    val callback = async(Dispatchers.IO) {
                        try {
                            listener.awaitTicket(state)
                        } catch (error: java.io.IOException) {
                            // Closing the listener interrupts a blocking accept. Preserve the
                            // lifecycle cancellation or timeout instead of reporting a login error.
                            currentCoroutineContext().ensureActive()
                            throw error
                        }
                    }
                    try {
                        currentCoroutineContext().ensureActive()
                        try {
                            openBrowser(destination)
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (_: Exception) {
                            fail(Problem.DINGTALK_BROWSER)
                        }
                        callback.await().also {
                            if (expiresAt <= System.currentTimeMillis()) fail(Problem.DINGTALK_EXPIRED)
                        }
                    } finally {
                        callback.cancel()
                        listener.close()
                    }
                }
            } ?: fail(Problem.DINGTALK_EXPIRED)
        }
        currentCoroutineContext().ensureActive()
        return request(Route.EXCHANGE, json {
            addProperty("state", transaction)
            addProperty("ticket", ticket)
            addProperty("verifier", verifier)
        }).also { transaction = null }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: SparkException) {
        throw error
    } catch (_: Exception) {
        fail(Problem.DINGTALK_FAILED)
    } finally {
        transaction?.let { state ->
            cleanup(Route.ABORT, json {
                addProperty("state", state)
                addProperty("verifier", verifier)
            })
        }
    }
}
