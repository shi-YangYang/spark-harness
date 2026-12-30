package com.sparkharness.android.team

import com.google.gson.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.File
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPair
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.security.spec.ECPrivateKeySpec
import java.util.Base64

class MobileCipherTest {
    private val vector = parse(File("../../tests/mobile-vector.json").readBytes())
    private val header = vector.getAsJsonObject("header").read { header() }
    private val computer = vector["computerPublic"].asString

    private fun phone(): KeyPair {
        val params = (phoneKey().public as ECPublicKey).params
        val public = peerKey(vector["phonePublic"].asString, params)
        val scalar = MessageDigest.getInstance("SHA-256").digest(vector["phoneSeed"].asString.toByteArray())
        val private = KeyFactory.getInstance("EC").generatePrivate(ECPrivateKeySpec(BigInteger(1, scalar), params))
        return KeyPair(public, private)
    }

    private fun entry(key: String) = vector.getAsJsonObject(key)
    private fun envelope(key: String = "reply"): JsonObject = header.fields().apply {
        add("iv", entry(key)["iv"])
        add("data", entry(key)["data"])
    }

    @Test fun nodeVectorSealsRequestAndAuthenticatesReplyByteForByte() {
        val seed = object : SecureRandom() {
            override fun nextBytes(bytes: ByteArray) {
                Base64.getUrlDecoder().decode(entry("request")["iv"].asString).copyInto(bytes)
            }
        }
        val cipher = MobileCipher(phone(), computer, seed)
        val request = parse(entry("request")["json"].asString.toByteArray())
        assertEquals(envelope("request"), cipher.seal(header, request))
        val reply = cipher.open(header, envelope())
        assertEquals(entry("reply")["json"].asString, reply.toString())
        assertEquals("初次见面", decodeReply(request, reply) { obj("session") { session() } }.title)
    }

    @Test fun rejectsWrongDirectionWrongHeaderNonCanonicalOrDamagedPayloadAndRevokedKey() {
        val cipher = MobileCipher(phone(), computer)
        for (bad in listOf(
            envelope("request"),
            envelope().apply { addProperty("requestId", header.channelId) },
            envelope().apply { addProperty("expiresAt", header.expiresAt + 1) },
            envelope().apply { addProperty("iv", "AA") },
            envelope().apply { addProperty("data", get("data").asString + "=") },
            envelope().apply { addProperty("data", "A" + get("data").asString.drop(1)) },
            envelope().apply { addProperty("unexpected", true) },
        )) {
            val fragment = bad["data"].asString.take(12)
            val problem = assertThrows(SparkException::class.java) { cipher.open(header, bad) }
            assertEquals(Problem.PROTOCOL, problem.problem)
            assertFalse(problem.toString().contains(fragment))
        }
        assertThrows(SparkException::class.java) { MobileCipher(phone(), (byteArrayOf(4) + ByteArray(64)).base64Url()) }
        val oversize = json { addProperty("text", "汉".repeat(31_000)) }
        assertEquals(Problem.TOO_LARGE, assertThrows(SparkException::class.java) { cipher.seal(header, oversize) }.problem)
        assertNotEquals(cipher.seal(header, json())["iv"], cipher.seal(header, json())["iv"])
        cipher.close()
        assertThrows(SparkException::class.java) { cipher.open(header, envelope()) }
    }

    @Test fun schemaIsStrictAndEveryProjectedOwnerMustMatch() {
        for (bad in listOf("""{"index":1,"index":2}""", """{"index":null}""", """{"index":1.5}""", """{"index":"1"}""")) {
            assertThrows(SparkException::class.java) { parse(bad.toByteArray()).read { long("index") } }
        }
        val request = parse(entry("request")["json"].asString.toByteArray())
        for (bad in listOf(
            """{"action":"stop","session":{"id":"s1"}}""",
            """{"action":"send","session":{"id":"s2"}}""",
            """{"action":"send","session":{"id":"s1"},"unexpected":"private"}""",
            """{"action":"error","code":"denied","detail":"private"}""",
        )) {
            val error = assertThrows(SparkException::class.java) {
                decodeReply(request, parse(bad.toByteArray())) { obj("session") { id("id") } }
            }
            assertEquals(Problem.PROTOCOL, error.problem)
        }
        for (key in listOf("workspaceId", "fileId", "friendId", "clientId", "through", "channel", "days", "promptId", "sendReceipt")) {
            val query = json { addProperty("action", "fixture"); addProperty(key, "expected") }
            val reply = query.deepCopy().apply { addProperty(key, "other") }
            assertThrows(SparkException::class.java) { decodeReply(query, reply) { text(key) } }
        }
    }

    @Test fun noApprovalOutsideAnExplicitCardOrAfterContinuation() {
        val approve = Answer.Approval(true)
        assertEquals("allowed-once", Prompt("x", PromptCard.Approval(ApprovalTool.READ, "读取说明"))
            .encode(approve)["decision"].asString)
        assertThrows(SparkException::class.java) { Prompt("x", PromptCard.Desktop).encode(approve) }
        val question = Question("选择", null, null, listOf(Option("甲"), Option("乙")), false)
        val batch = PromptCard.Questions(listOf(question), false, false)
        fun answer(vararg indices: Int) = Answer.Questions(listOf(Choice(indices.toList())))
        for (bad in listOf(approve, Answer.Cancel, answer(2), answer(0, 0), answer(), answer(0, 1))) {
            assertThrows(SparkException::class.java) { Prompt("x", batch).encode(bad) }
        }
        assertThrows(SparkException::class.java) { Prompt("x", batch.copy(continued = true)).encode(answer(0)) }
        assertThrows(SparkException::class.java) { checkedText("Dsh-Plugin:example") }
    }
}
