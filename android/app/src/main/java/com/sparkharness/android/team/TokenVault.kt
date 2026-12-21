package com.sparkharness.android.team

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal interface TokenVault {
    fun load(): String?
    fun save(token: String)
    fun clear()
}

/** The installation's team origin is authenticated, not taken from disk. */
internal class AndroidVault(context: Context, origin: String) : TokenVault {
    private val file = AtomicFile(File(context.applicationContext.noBackupFilesDir, "team-v1"))
    private val aad = ("SparkTeam/v1\n" + origin).toByteArray()
    private val alias = "spark.team.v1"
    private fun keys() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun createKey(): SecretKey = KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
        val purpose = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        init(
            KeyGenParameterSpec.Builder(alias, purpose)
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        generateKey()
    }

    override fun save(token: String) = protect {
        val gcm = Cipher.getInstance("AES/GCM/NoPadding")
        gcm.init(Cipher.ENCRYPT_MODE, createKey())
        gcm.updateAAD(aad)
        val encoded = gcm.iv + gcm.doFinal(token.toByteArray())
        val stream = file.startWrite()
        try {
            stream.write(encoded)
            file.finishWrite(stream)
        } catch (e: Exception) {
            file.failWrite(stream)
            throw e
        }
    }

    override fun load(): String? = protect {
        val bytes = try {
            file.openRead().use {
                require(it.channel.size() == 12L + 43 + 16)
                it.readBytes()
            }
        } catch (_: FileNotFoundException) {
            return@protect null
        }
        val gcm = Cipher.getInstance("AES/GCM/NoPadding")
        gcm.init(Cipher.DECRYPT_MODE, keys().getKey(alias, null), GCMParameterSpec(128, bytes, 0, 12))
        gcm.updateAAD(aad)
        val token = gcm.doFinal(bytes, 12, bytes.size - 12).toString(Charsets.UTF_8)
        require(opaquePattern.matches(token))
        token
    }

    override fun clear() {
        file.delete()
        try {
            keys().deleteEntry(alias)
        } catch (_: Exception) {
            if (file.baseFile.exists()) fail(Problem.KEYSTORE)
        }
    }

    private inline fun <T> protect(operation: () -> T): T {
        try {
            return operation()
        } catch (_: Exception) {
            clear()
            fail(Problem.KEYSTORE)
        }
    }
}
