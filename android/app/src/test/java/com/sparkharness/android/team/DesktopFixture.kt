package com.sparkharness.android.team

import com.google.gson.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.util.Base64
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Test-only desktop peer. Exercise HTTP + real per-channel crypto instead of mocking Workbench. */
internal class DesktopFixture(private val relay: TestRelay) {
    val first = UUID.randomUUID().toString()
    val second = UUID.randomUUID().toString()
    val inputs = CopyOnWriteArrayList<JsonObject>()
    private val key = phoneKey()
    private var phone = ""
    private var computer = ""
    private var channel = ""
    var answer: (JsonObject) -> String = ::example

    init { relay.reply = ::route }

    fun route(request: RequestRecord): Reply {
        if (request.route.startsWith("mobile/")) assertTrue(request.authenticated)
        val body = request.body
        return when (request.route) {
            "mobile/computers" -> Reply("""{"computers":[{"id":"$first","name":"电脑"},{"id":"$second","name":"电脑"}]}""")
            "mobile/connect" -> {
                computer = body["computerId"].asString
                phone = body["publicKey"].asString
                channel = UUID.randomUUID().toString()
                Reply("""{"channelId":"$channel","publicKey":"${key.publicText()}","serverTime":1800000000000}""")
            }
            "mobile/pulse" -> Reply("""{"serverTime":1800000000000}""")
            "mobile/call" -> {
                val header = body.deepCopy().read {
                    val h = header()
                    assertEquals(channel, h.channelId)
                    assertEquals(computer, h.computerId)
                    assertEquals(1_800_000_012_000L, h.expiresAt)
                    val iv = Base64.getUrlDecoder().decode(text("iv"))
                    val bytes = Base64.getUrlDecoder().decode(text("data"))
                    inputs.add(parse(crypt(h, iv, bytes, "request")))
                    h
                }
                val result = answer(inputs.last()).toByteArray()
                val iv = ByteArray(12).also(SecureRandom()::nextBytes)
                val encrypted = crypt(header, iv, result, "reply")
                Reply(header.fields().apply {
                    addProperty("iv", iv.base64Url())
                    addProperty("data", encrypted.base64Url())
                }.toString())
            }
            else -> relay.default(request)
        }
    }

    private fun crypt(h: Header, iv: ByteArray, data: ByteArray, direction: String): ByteArray {
        val public = peerKey(phone, (key.public as ECPublicKey).params)
        val secret = KeyAgreement.getInstance("ECDH").run {
            init(key.private)
            doPhase(public, true)
            generateSecret()
        }
        val aad = "SparkMobile/v1\n$direction\n${h.computerId}\n$channel\n${h.requestId}\n${h.expiresAt}\n${key.publicText()}\n$phone"
            .toByteArray()
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec("SparkMobile/v1".toByteArray(), "HmacSHA256"))
        mac.init(SecretKeySpec(mac.doFinal(secret), "HmacSHA256"))
        mac.update(aad)
        mac.update(1.toByte())
        val aes = Cipher.getInstance("AES/GCM/NoPadding")
        val mode = if (direction == "request") Cipher.DECRYPT_MODE else Cipher.ENCRYPT_MODE
        aes.init(mode, SecretKeySpec(mac.doFinal(), "AES"), GCMParameterSpec(128, iv))
        aes.updateAAD(aad)
        return aes.doFinal(data)
    }

    private fun example(input: JsonObject): String {
        val action = input["action"].asString
        val session = """{"id":"s","title":"新会话","updatedAt":1700000000001,"running":false,"outcome":"completed","pinned":true}"""
        val msg = """{"id":10,"kind":"reply","mine":false,"createdAt":1700000000002,"text":"完成","replyTo":9}"""
        val counters = """"requests":1,"uncachedInputTokens":2,"outputTokens":3,"cacheReadTokens":4,"cacheWriteTokens":5"""
        val fields = when (action) {
            "overview" -> """"workspaces":[{"id":"w","name":"项目"}],"models":[{"id":"m","name":"模型","vision":true}],"presets":[],"defaultWorkspaceId":"w""""
            "sessions" -> """"sessions":[$session],"total":1"""
            "history" -> """"session":$session,"messages":[{"index":9,"role":"assistant","text":"答","partial":true}],"hasMore":true"""
            "create", "selectModel", "send", "rename", "pin", "archive", "stop" -> """"session":$session"""
            "files" -> """"workspaceId":"w","entries":[{"id":"f","name":"1.txt","path":"1.txt","kind":"file"}],"total":1,"incomplete":false"""
            "preview" -> """"workspaceId":"w","fileId":"f","path":"1.txt","bytes":1,"text":"1","truncated":false,"attachmentId":"a""""
            "pending" -> """"session":$session,"prompt":{"id":"p","card":{"kind":"question","questions":[{"question":"选哪项？","options":[{"label":"第一项"}],"multi":true}],"cancellable":true,"continued":false}}"""
            "respond" -> """"session":$session,"promptId":"p""""
            "friends" -> """"friends":[{"id":"friend","name":"联系人","handle":"friend","canAsk":true,"taskRevision":3,"unread":1,"last":$msg}],"total":1"""
            "friendHistory" -> """"friendId":"friend","messages":[$msg],"hasMore":false"""
            "friendRead" -> """"friendId":"friend","through":10"""
            "friendSend" -> """"friendId":"friend","clientId":${input["clientId"]},"messageId":11"""
            "usage" -> """"channel":"peer","days":7,"totals":{$counters},"models":[{"label":"模型",$counters}],"total":1,"partial":1"""
            else -> error("Unexpected action")
        }
        return """{"action":"$action",$fields}"""
    }
}
