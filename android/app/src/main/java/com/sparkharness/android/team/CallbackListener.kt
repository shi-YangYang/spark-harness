package com.sparkharness.android.team

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.TimeUnit

/** A single-use, loopback-only handoff. Never reflect query values in the page. */
internal class CallbackListener : AutoCloseable {
    private val server = ServerSocket()
    @Volatile private var socket: Socket? = null

    fun bind(): Int {
        server.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 4)
        return server.localPort.also { if (it !in 1024..65535) fail(Problem.DINGTALK_FAILED) }
    }

    override fun close() {
        server.close()
        socket?.close()
    }

    suspend fun awaitTicket(state: String): String {
        while (true) {
            currentCoroutineContext().ensureActive()
            val result = server.accept().use { client ->
                socket = client
                currentCoroutineContext().ensureActive()
                val result = try {
                    read(client, state)
                } catch (_: IOException) {
                    null
                }
                try {
                    respond(client, result)
                } catch (_: IOException) {
                    // A browser may leave immediately after a valid callback.
                }
                socket = null
                result
            } ?: continue
            return when (result) {
                "denied" -> fail(Problem.DINGTALK_DENIED)
                "expired" -> fail(Problem.DINGTALK_EXPIRED)
                "failed" -> fail(Problem.DINGTALK_FAILED)
                else -> result
            }
        }
    }

    private fun read(client: Socket, state: String): String? {
        client.soTimeout = 1_500
        val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(3)
        val stream = client.getInputStream().buffered()
        val request = StringBuilder()
        while (!request.endsWith("\r\n\r\n")) {
            if (request.length >= 4096 || System.nanoTime() >= until) return null
            val byte = stream.read()
            if (byte !in 32..126 && byte != 13 && byte != 10) return null
            request.append(byte.toChar())
        }
        val lines = request.dropLast(4).split("\r\n")
        val match = Regex("""GET /dingtalk/callback\?([A-Za-z0-9_=&-]+) HTTP/1\.[01]""")
            .matchEntire(lines.first()) ?: return null
        val headers = lines.drop(1)
        if (headers.any { !it.matches(Regex("""[a-zA-Z0-9_-]+:.*""")) }) return null
        val host = headers.singleOrNull { it.startsWith("Host:", ignoreCase = true) } ?: return null
        if (host.substringAfter(':').trim() != "127.0.0.1:" + server.localPort) return null
        val params = match.groupValues[1].split('&')
        if (params.size != 2 || params.count { it == "state=" + state } != 1) return null
        val parameter = params.single { it != "state=" + state }
        val value = parameter.substringAfter('=')
        return when {
            parameter.startsWith("ticket=") && opaquePattern.matches(value) -> value
            parameter.startsWith("error=") && value in setOf("denied", "failed", "expired") -> value
            else -> null
        }
    }

    private fun respond(client: Socket, result: String?) {
        val status = if (result == null) "400 Bad Request" else "200 OK"
        val title = if (result?.length == 43) "已收到钉钉授权" else "钉钉授权未完成"
        val html = if (result == null) "" else
            "<!doctype html><html lang=\"zh-CN\"><meta name=\"viewport\" content=\"width=device-width\">" +
                "<title>Spark Harness</title><h1>" + title + "</h1><p>请返回 Spark Harness 查看登录结果。</p></html>"
        val headers = listOf(
            "HTTP/1.1 " + status, "Connection: close", "Cache-Control: no-store",
            "Referrer-Policy: no-referrer", "X-Content-Type-Options: nosniff",
            "Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
            "Content-Type: text/html; charset=utf-8", "Content-Length: " + html.toByteArray().size,
        )
        client.getOutputStream().write((headers.joinToString("\r\n") + "\r\n\r\n" + html).toByteArray())
    }
}
