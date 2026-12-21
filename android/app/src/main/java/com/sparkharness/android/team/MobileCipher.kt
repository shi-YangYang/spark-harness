package com.sparkharness.android.team

import com.google.gson.JsonObject
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.security.spec.ECFieldFp
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

internal const val MOBILE_BYTES = 88 * 1024
private const val VERSION = "SparkMobile/v1"
internal fun ByteArray.base64Url(): String = Base64.getUrlEncoder().withoutPadding().encodeToString(this)

private fun binary(value: String, size: IntRange): ByteArray {
    val bytes = Base64.getUrlDecoder().decode(value)
    protocol(bytes.size in size && bytes.base64Url() == value)
    return bytes
}

internal data class Header(
    val computerId: String,
    val channelId: String,
    val requestId: String,
    val expiresAt: Long,
) {
    fun fields() = json {
        addProperty("computerId", computerId)
        addProperty("channelId", channelId)
        addProperty("requestId", requestId)
        addProperty("expiresAt", expiresAt)
    }
}

internal fun Wire.header() = Header(uuid("computerId"), uuid("channelId"), uuid("requestId"), long("expiresAt", 1))

internal fun phoneKey(): KeyPair = KeyPairGenerator.getInstance("EC").run {
    initialize(ECGenParameterSpec("secp256r1"))
    generateKeyPair()
}

private fun BigInteger.coordinate(): ByteArray {
    val unsigned = toByteArray().takeLast(32).toByteArray()
    return ByteArray(32 - unsigned.size) + unsigned
}

internal fun KeyPair.publicText(): String {
    val point = (public as ECPublicKey).w
    return (byteArrayOf(4) + point.affineX.coordinate() + point.affineY.coordinate()).base64Url()
}

internal fun peerKey(value: String, params: ECParameterSpec): ECPublicKey {
    val bytes = binary(value, 65..65)
    protocol(bytes[0] == 4.toByte())
    val x = BigInteger(1, bytes.copyOfRange(1, 33))
    val y = BigInteger(1, bytes.copyOfRange(33, 65))
    val curve = params.curve
    val p = (curve.field as ECFieldFp).p
    protocol(x < p && y < p && (y * y).mod(p) == ((x * x + curve.a) * x + curve.b).mod(p))
    return KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(ECPoint(x, y), params)) as ECPublicKey
}

private fun hmac(key: ByteArray, data: ByteArray) = Mac.getInstance("HmacSHA256").run {
    init(SecretKeySpec(key, "HmacSHA256"))
    doFinal(data)
}

private inline fun <T> guarded(operation: () -> T): T {
    try {
        return operation()
    } catch (error: SparkException) {
        throw error
    } catch (_: Exception) {
        fail(Problem.PROTOCOL)
    }
}

/** Per-channel PRK. The private key and ECDH secret do not survive the handshake. */
internal class MobileCipher(
    phone: KeyPair,
    private val computerPublic: String,
    private val random: SecureRandom = SecureRandom(),
) : AutoCloseable {
    private val phonePublic = phone.publicText()
    private var prk: ByteArray? = guarded {
        val peer = peerKey(computerPublic, (phone.public as ECPublicKey).params)
        val secret = KeyAgreement.getInstance("ECDH").run {
            init(phone.private)
            doPhase(peer, true)
            generateSecret()
        }
        try {
            protocol(secret.size in 1..32)
            val fixed = ByteArray(32 - secret.size) + secret
            try {
                hmac(VERSION.toByteArray(), fixed)
            } finally {
                fixed.fill(0)
            }
        } finally {
            secret.fill(0)
        }
    }

    @Synchronized
    override fun close() {
        prk?.fill(0)
        prk = null
    }

    @Synchronized
    private fun crypt(mode: Int, header: Header, iv: ByteArray, bytes: ByteArray): ByteArray {
        val direction = if (mode == Cipher.ENCRYPT_MODE) "request" else "reply"
        val aad = listOf(
            VERSION, direction, header.computerId, header.channelId, header.requestId,
            header.expiresAt.toString(), computerPublic, phonePublic,
        ).joinToString("\n").toByteArray()
        val key = hmac(prk ?: fail(Problem.DISCONNECTED), aad + 1.toByte())
        try {
            return Cipher.getInstance("AES/GCM/NoPadding").run {
                init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
                updateAAD(aad)
                doFinal(bytes)
            }
        } finally {
            key.fill(0)
        }
    }

    fun seal(header: Header, request: JsonObject): JsonObject = guarded {
        val bytes = request.toString().toByteArray()
        if (bytes.size > MOBILE_BYTES) fail(Problem.TOO_LARGE)
        val iv = ByteArray(12).also(random::nextBytes)
        val data = crypt(Cipher.ENCRYPT_MODE, header, iv, bytes)
        header.fields().apply {
            addProperty("iv", iv.base64Url())
            addProperty("data", data.base64Url())
        }
    }

    fun open(expected: Header, envelope: JsonObject): JsonObject = guarded {
        envelope.read {
            protocol(header() == expected)
            val iv = binary(text("iv"), 12..12)
            val data = binary(text("data"), 16..(MOBILE_BYTES + 16))
            parse(crypt(Cipher.DECRYPT_MODE, expected, iv, data))
        }
    }
}
