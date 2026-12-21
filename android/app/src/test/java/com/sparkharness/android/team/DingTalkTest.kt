package com.sparkharness.android.team

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetSocketAddress
import java.net.Socket
import java.security.MessageDigest

class DingTalkTest {
    private val state = opaque()
    private val ticket = opaque()
    private var port = 0
    private var challenge = ""

    private fun TestRelay.enabled(alter: (String) -> String = { it }) {
        reply = { request ->
            if (request.route == "auth/dingtalk/start") {
                port = request.body["port"].asInt
                challenge = request.body["challenge"].asString
                assertFalse(request.authenticated)
                val provider = "https://login.dingtalk.com/oauth2/auth".toHttpUrl().newBuilder()
                    .addQueryParameter("client_id", "ding-local")
                    .addQueryParameter("redirect_uri", origin + "/v1/auth/dingtalk/callback")
                    .addQueryParameter("scope", "openid corpid").addQueryParameter("response_type", "code")
                    .addQueryParameter("prompt", "consent").addQueryParameter("corpId", "corp-local")
                    .addQueryParameter("state", state).build()
                Reply(json {
                    addProperty("state", state)
                    addProperty("url", alter(provider.toString()))
                    addProperty("expiresAt", System.currentTimeMillis() + 30_000)
                }.toString())
            } else default(request)
        }
    }

    private fun callback(
        path: String = "/dingtalk/callback?state=" + state + "&ticket=" + ticket,
        method: String = "GET",
        host: String = "127.0.0.1:" + port,
    ): String = Socket().use { socket ->
        socket.connect(InetSocketAddress("127.0.0.1", port), 2_000)
        socket.soTimeout = 2_000
        val request = method + " " + path + " HTTP/1.1\r\nHost: " + host + "\r\n\r\n"
        socket.getOutputStream().write(request.toByteArray())
        socket.getInputStream().readBytes().toString(Charsets.UTF_8)
    }

    @Test fun rejectsMalformedLoopbackRequestsThenExchangesOneChallenge() = runBlocking {
        TestRelay().use { relay ->
            relay.enabled()
            assertTrue(relay.client.loginMethods().dingtalk)
            val account = relay.client.loginWithDingTalk { url ->
                assertTrue(url.startsWith("https://login.dingtalk.com/oauth2/auth?"))
                assertFalse(url.contains(challenge) || url.contains(relay.token) || url.contains("verifier"))
                assertEquals(state, url.toHttpUrl().queryParameter("state"))
                val path = "/dingtalk/callback?state=" + state + "&ticket=" + ticket
                val invalid = listOf(
                    callback(method = "POST"), callback(host = "other.example"),
                    callback(host = "127.0.0.1:" + port + "\r\nHost: 127.0.0.1:" + port),
                    callback(path.replace("callback", "other")), callback(path.replace(state, opaque())),
                    callback(path + "&state=" + state), callback(path + "&error=denied"), callback(path.dropLast(1)),
                )
                assertTrue(invalid.all { it.startsWith("HTTP/1.1 400") })
                val page = callback()
                assertTrue(page.startsWith("HTTP/1.1 200") && page.contains("返回 Spark Harness"))
                assertTrue(page.contains("Cache-Control: no-store") && page.contains("Referrer-Policy: no-referrer"))
                assertFalse(page.contains(state) || page.contains(ticket) || page.contains(relay.token))
            }
            assertEquals("alice", account.handle)
            val exchange = relay.ledger.single { it.route == "auth/dingtalk/exchange" }
            assertEquals("Android", exchange.platform)
            assertEquals(state, exchange.body["state"].asString)
            assertEquals(ticket, exchange.body["ticket"].asString)
            val hash = MessageDigest.getInstance("SHA-256").digest(exchange.body["verifier"].asString.toByteArray())
            assertEquals(challenge, hash.base64Url())
            assertTrue(relay.vault.value == relay.token)
            assertTrue(runCatching { callback() }.isFailure)
            assertTrue(relay.ledger.none { it.route.endsWith("/cancel") })
        }
    }

    @Test fun refusesExtraOrOffTeamProviderParametersAndRevokesEachStart() = runBlocking {
        TestRelay().use { relay ->
            val invalid: List<(String) -> String> = listOf(
                { it.replace("login.dingtalk.com", "login.dingtalk.com.example") },
                { it.replace("relay.example", "other.example") },
                { it + "&state=" + state },
                { it.replace("openid", "different") },
            )
            for (alter in invalid) {
                relay.enabled(alter)
                expectProblem(Problem.DINGTALK_REDIRECT) {
                    relay.client.loginWithDingTalk { error("Browser must not open") }
                }
                assertTrue(runCatching { callback() }.isFailure)
            }
            assertEquals(invalid.size, relay.ledger.count { it.route == "auth/dingtalk/cancel" })
            assertNull(relay.vault.value)
        }
    }

    @Test fun userCancellationAndDeniedConsentCloseListenerWithoutPublishingLogin() = runBlocking {
        TestRelay().use { relay ->
            relay.enabled()
            val opened = CompletableDeferred<Unit>()
            val attempt = async { relay.client.loginWithDingTalk { opened.complete(Unit) } }
            withTimeout(5_000) {
                opened.await()
                attempt.cancelAndJoin()
            }
            assertTrue(runCatching { callback() }.isFailure)
            val revoked = relay.ledger.single { it.route == "auth/dingtalk/cancel" }
            val verifier = revoked.body["verifier"].asString
            assertEquals(challenge, MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()).base64Url())
            expectProblem(Problem.DINGTALK_DENIED) {
                relay.client.loginWithDingTalk {
                    val page = callback("/dingtalk/callback?state=" + state + "&error=denied")
                    assertTrue(page.contains("授权未完成"))
                }
            }
            assertNull(relay.vault.value)
            assertTrue(relay.ledger.none { it.route.endsWith("/exchange") })
        }
    }
}
