package com.sparkharness.android.workbench

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.exifinterface.media.ExifInterface
import com.sparkharness.android.team.Preview
import com.sparkharness.android.team.Target
import com.sparkharness.android.team.Workbench
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.ByteBuffer
import kotlin.math.max
import kotlin.math.roundToInt

internal enum class ImportKind { TEXT, IMAGE }

internal class ImportTicket(val target: Target, val kind: ImportKind) {
    var result by mutableStateOf<LocalInput?>(null)
}

internal sealed interface LocalInput {
    class Error(val hint: String) : LocalInput
    class Text(val text: String) : LocalInput
    class Photo(val jpeg: ByteArray, val width: Int, val height: Int) : LocalInput, Attachment
}
internal sealed interface Attachment {
    class File(val preview: Preview) : Attachment
}

internal suspend fun readDocument(resolver: ContentResolver, uri: Uri, kind: ImportKind): LocalInput =
    withContext(Dispatchers.IO) {
        if (uri.scheme != ContentResolver.SCHEME_CONTENT || uri.authority.isNullOrBlank()) {
            return@withContext LocalInput.Error("只能选择系统文件选择器中的内容。")
        }
        try {
            val limit = if (kind == ImportKind.IMAGE) 16 * 1024 * 1024 else 64 * 1024
            val source = resolver.openInputStream(uri) ?: return@withContext LocalInput.Error("无法打开文件，请重新选择。")
            val bytes = source.use { it.bounded(limit) } ?: return@withContext LocalInput.Error(
                if (kind == ImportKind.IMAGE) "请选择小于 16 MB 的图片。" else "请选择 16,384 字以内的纯文本。",
            )
            if (kind == ImportKind.TEXT) importText(bytes) else importImage(bytes)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            LocalInput.Error("无法读取所选文件，请检查格式与访问权限。")
        }
    }

internal suspend fun InputStream.bounded(limit: Int): ByteArray? {
    val bytes = ByteArrayOutputStream()
    val buffer = ByteArray(16_384)
    while (true) {
        currentCoroutineContext().ensureActive()
        val count = read(buffer)
        if (count < 0) return bytes.toByteArray()
        if (count == 0 || bytes.size() + count > limit) return null
        bytes.write(buffer, 0, count)
    }
}

internal fun importText(bytes: ByteArray): LocalInput {
    val text = try {
        Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString().removePrefix("\uFEFF")
    } catch (_: java.nio.charset.CharacterCodingException) {
        return LocalInput.Error("请选择 UTF-8 编码的纯文本。")
    }
    return when {
        text.length > Workbench.MAX_TEXT -> LocalInput.Error("文本超过 16,384 字，请缩短后再添加。")
        text.isBlank() -> LocalInput.Error("所选文件没有文字。")
        text.any { it.isISOControl() && it !in "\t\n\r" } -> LocalInput.Error("文件包含非文本内容。")
        else -> LocalInput.Text(text)
    }
}

private suspend fun importImage(bytes: ByteArray): LocalInput {
    val info = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, info)
    val longSide = max(info.outWidth, info.outHeight)
    if (info.outWidth <= 0 || info.outHeight <= 0 ||
        info.outMimeType !in setOf("image/jpeg", "image/png", "image/webp")) {
        return LocalInput.Error("请选择 JPEG、PNG 或 WebP 图片。")
    }
    if (longSide > 16_384 || info.outWidth.toLong() * info.outHeight > 64_000_000L) {
        return LocalInput.Error("图片分辨率过高，请先缩小再选择。")
    }
    val options = BitmapFactory.Options()
    while (longSide / options.inSampleSize.coerceAtLeast(1) > 1_800) {
        options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
    }
    val original = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        ?: return LocalInput.Error("无法解码这张图片。")
    try {
        val exif = bytes.inputStream().use { ExifInterface(it) }
        val transform = Matrix().apply {
            if (exif.isFlipped) postScale(-1f, 1f)
            postRotate(exif.rotationDegrees.toFloat())
        }
        for (bound in listOf(1100, 850, 640, 480, 320, 240)) {
            currentCoroutineContext().ensureActive()
            val scale = minOf(1f, bound.toFloat() / max(original.width, original.height))
            val matrix = Matrix(transform).apply { postScale(scale, scale) }
            if (minOf(original.width, original.height).times(scale).roundToInt() == 0) break
            val resized = Bitmap.createBitmap(original, 0, 0, original.width, original.height, matrix, true)
            try {
                if (max(resized.width, resized.height) > 1600 || resized.width * resized.height > 1_440_000) continue
                for (quality in listOf(85, 68, 50)) {
                    currentCoroutineContext().ensureActive()
                    val output = ByteArrayOutputStream()
                    if (resized.compress(Bitmap.CompressFormat.JPEG, quality, output) &&
                        output.size() in 4..Workbench.MAX_JPEG_BYTES) {
                        return LocalInput.Photo(output.toByteArray(), resized.width, resized.height)
                    }
                }
            } finally {
                if (resized !== original) resized.recycle()
            }
        }
        return LocalInput.Error("图片无法压缩到 40 KB，请换一张图片。")
    } finally {
        original.recycle()
    }
}
