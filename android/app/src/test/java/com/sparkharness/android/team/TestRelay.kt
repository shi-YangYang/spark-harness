package com.sparkharness.android.team

import com.google.gson.JsonObject
import com.sun.net.httpserver.HttpServer
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import java.io.IOException
import java.net.InetSocketAddress
import java.security.SecureRandom
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

internal class MemoryVault : TokenVault {
    var value: String? = null
    override fun load() = value
    override fun save(token: String) { value = token }
    override fun clear() { value = null }
}

internal class Reply(
    val body: String = """{"ok":true}""",
    val status: Int = 200,
    val headers: Map<String, String> = emptyMap(),
)

internal class RequestRecord(
    val route: String, val body: JsonObject, val authenticated: Boolean, val peerPort: Int, val platform: String?,
)
internal fun opaque() = ByteArray(32).also(SecureRandom()::nextBytes).base64Url()

/** Translate only the fixture origin to an ephemeral HTTP listener. No DNS, accounts or providers. */
internal class TestRelay : AutoCloseable {
    private val pool = Executors.newCachedThreadPool()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val failures = CopyOnWriteArrayList<Throwable>()
    val origin = "https://relay.example:8443"
    val token = opaque()
    val ledger = CopyOnWriteArrayList<RequestRecord>()
    val elapsed = AtomicLong(250)
    val vault = MemoryVault()
    val client: TeamClient
    var reply: (RequestRecord) -> Reply = { default(it) }

    init {
        server.executor = pool
        server.createContext("/") { exchange ->
            exchange.use {
                val result = try {
                    assertEquals(null, it.requestURI.query)
                    val route = it.requestURI.path.removePrefix("/v1/")
                    val bytes = it.requestBody.readBytes()
                    val body = if (bytes.isNotEmpty()) parse(bytes) else json()
                    val auth = it.requestHeaders.getFirst("Authorization")
                    if (auth != null) assertTrue(auth == "Bearer " + token)
                    val platform = it.requestHeaders.getFirst("X-Spark-Platform")
                    if (route != "login" && route != "auth/dingtalk/exchange") {
                        assertEquals(if (route == "session") "Android" else null, platform)
                    }
                    val record = RequestRecord(route, body, auth != null, it.remoteAddress.port, platform)
                    ledger.add(record)
                    reply(record)
                } catch (error: Throwable) {
                    failures.add(error)
                    Reply("{}", 500)
                }
                try {
                    it.responseHeaders.set("Content-Type", "application/json; charset=utf-8")
                    result.headers.forEach { (key, value) -> it.responseHeaders.set(key, value) }
                    val bytes = result.body.toByteArray()
                    it.sendResponseHeaders(result.status, bytes.size.toLong())
                    it.responseBody.write(bytes)
                } catch (_: IOException) {
                    // Cancellation may close an in-flight request.
                }
            }
        }
        server.start()
        val builder = OkHttpClient.Builder().proxy(java.net.Proxy.NO_PROXY).addInterceptor { chain ->
            val request = chain.request()
            check(request.url.toString().startsWith(origin + "/v1/"))
            val uri = "http://127.0.0.1:" + server.address.port + request.url.encodedPath
            chain.proceed(request.newBuilder().url(uri).build())
        }
        client = TeamClient(TeamHttp(origin, builder), vault, elapsed::get)
    }

    fun default(request: RequestRecord): Reply {
        assertEquals(!request.route.startsWith("auth/") && request.route != "login", request.authenticated)
        return when (request.route) {
            "auth/methods" -> Reply("""{"password":true,"dingtalk":true}""")
            "login", "auth/dingtalk/exchange" ->
                Reply("""{"user":{"handle":"alice","displayName":"同事"},"token":"${token}"}""")
            "session" -> Reply("""{"handle":"alice"}""")
            "auth/dingtalk/cancel", "logout", "mobile/disconnect", "mobile/cancel" -> Reply()
            else -> error("Unexpected route: " + request.route)
        }
    }

    override fun close() {
        server.stop(0)
        pool.shutdownNow()
        failures.firstOrNull()?.let { throw it }
    }
}

internal suspend fun expectProblem(problem: Problem, action: suspend () -> Unit): SparkException {
    try {
        action()
    } catch (error: SparkException) {
        assertEquals(problem, error.problem)
        return error
    }
    error("Expected failure: " + problem)
}
