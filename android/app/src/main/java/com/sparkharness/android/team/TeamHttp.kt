package com.sparkharness.android.team

import com.google.gson.JsonObject
import com.sparkharness.android.BuildConfig
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal enum class Route(val path: String) {
    METHODS("auth/methods"), LOGIN("login"), SESSION("session"), LOGOUT("logout"),
    START("auth/dingtalk/start"), EXCHANGE("auth/dingtalk/exchange"), ABORT("auth/dingtalk/cancel"),
    COMPUTERS("mobile/computers"), CONNECT("mobile/connect"), PULSE("mobile/pulse"),
    CALL("mobile/call"), CANCEL("mobile/cancel"), DISCONNECT("mobile/disconnect"),
}

private const val MAX_BYTES = 128 * 1024

/** Mark every POST as one-shot, including on 408/503 with Retry-After: 0. */
private class JsonBody(value: JsonObject) : RequestBody() {
    private val bytes = value.toString().toByteArray().also {
        if (it.size > MAX_BYTES) fail(Problem.TOO_LARGE)
    }
    override fun isOneShot() = true
    override fun contentLength() = bytes.size.toLong()
    override fun contentType() = "application/json; charset=utf-8".toMediaType()
    override fun writeTo(sink: BufferedSink) { sink.write(bytes) }
}

internal class TeamHttp(
    val origin: String,
    builder: OkHttpClient.Builder = OkHttpClient.Builder(),
) {
    init {
        val url = origin.toHttpUrl()
        require(url.username.isEmpty() && url.password.isEmpty() && url.query == null && url.fragment == null)
        require(url.encodedPath == "/" && (url.isHttps || BuildConfig.DEBUG && url.host == "127.0.0.1"))
    }

    private val client = builder
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        // Retire idle sockets before the relay's 5 s keep-alive and the 6 s list poll.
        // Bursts can still reuse a connection without replaying a one-shot POST.
        .connectionPool(ConnectionPool(2, 4, TimeUnit.SECONDS))
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .callTimeout(15, TimeUnit.SECONDS)
        .build()

    suspend fun request(route: Route, body: JsonObject? = null, token: String? = null): JsonObject {
        val request = Request.Builder()
            .url(origin + "/v1/" + route.path)
            .header("Accept", "application/json")
            .header("Cache-Control", "no-store")
            .apply {
                if (token != null) header("Authorization", "Bearer " + token)
                if (route == Route.LOGIN || route == Route.EXCHANGE || route == Route.SESSION) {
                    header("X-Spark-Platform", "Android")
                }
                if (body != null) post(JsonBody(body))
            }
            .build()
        return suspendCancellableCoroutine { pending ->
            val call = client.newCall(request)
            pending.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    pending.resumeWithException(transportError(e))
                }

                override fun onResponse(call: Call, response: Response) {
                    try {
                        val value = response.use { it.decode(route) }
                        pending.resume(value)
                    } catch (error: Exception) {
                        pending.resumeWithException(transportError(error))
                    }
                }
            })
        }
    }

    private fun transportError(error: Exception) = when (error) {
        is SparkException -> error
        is InterruptedIOException -> SparkException(Problem.TIMEOUT)
        is IOException -> SparkException(Problem.NETWORK)
        else -> SparkException(Problem.PROTOCOL)
    }

    private fun Response.decode(route: Route): JsonObject {
        // Status remains authoritative even for a proxy-generated non-JSON error.
        if (code != 200) {
            val error = runCatching { readObject().getAsJsonPrimitive("code")?.asString }.getOrNull()
            fail(httpProblem(code, error, route == Route.LOGIN))
        }
        return readObject()
    }

    private fun Response.readObject(): JsonObject {
        val entity = body ?: fail(Problem.PROTOCOL)
        protocol(entity.contentType()?.subtype == "json" && entity.contentLength() <= MAX_BYTES)
        val source = entity.source()
        protocol(!source.request(MAX_BYTES + 1L))
        return parse(source.readByteArray())
    }

    /** Bounded cleanup can finish even if the lifecycle just cancelled the caller. */
    suspend fun cleanup(
        route: Route,
        body: JsonObject,
        token: String? = null,
        onExpired: suspend () -> Unit = {},
    ): Boolean = withContext(NonCancellable) {
        withTimeoutOrNull(2_000) {
            try {
                request(route, body, token).read { flag("ok") }
            } catch (error: SparkException) {
                if (error.problem == Problem.SIGNED_OUT) onExpired()
                false
            }
        } ?: false
    }
}
