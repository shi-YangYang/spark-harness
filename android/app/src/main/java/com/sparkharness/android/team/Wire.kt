package com.sparkharness.android.team

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonPrimitive
import com.google.gson.Strictness
import com.google.gson.stream.JsonReader
import com.google.gson.stream.JsonToken
import java.io.StringReader
import java.nio.ByteBuffer

internal val handlePattern = Regex("[a-z0-9_-]{3,32}")
internal val opaquePattern = Regex("[A-Za-z0-9_-]{43}")
internal val reference = Regex("[A-Za-z0-9_-]{1,128}")
internal val uuid = Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
internal const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L

internal fun json(write: JsonObject.() -> Unit = {}): JsonObject = JsonObject().apply(write)

internal fun JsonObject.putId(key: String, value: String?) {
    if (value != null) {
        input(reference.matches(value))
        addProperty(key, value)
    }
}

// A bounded, strictly typed subset shared by the relay and encrypted replies.
// Gson's tree parser otherwise accepts duplicate keys and primitive coercions.
internal fun parse(bytes: ByteArray): JsonObject {
    try {
        val text = Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
        return JsonReader(StringReader(text)).use { reader ->
            reader.strictness = Strictness.STRICT
            val result = reader.value(0)
            protocol(result.isJsonObject && reader.peek() == JsonToken.END_DOCUMENT)
            result.asJsonObject
        }
    } catch (_: Exception) {
        fail(Problem.PROTOCOL)
    }
}

private fun JsonReader.value(depth: Int): JsonElement {
    protocol(depth <= 10)
    return when (peek()) {
        JsonToken.BEGIN_OBJECT -> {
            beginObject()
            val result = JsonObject()
            while (hasNext()) {
                val key = nextName()
                protocol(!result.has(key))
                result.add(key, value(depth + 1))
            }
            endObject()
            result
        }
        JsonToken.BEGIN_ARRAY -> {
            beginArray()
            val array = JsonArray()
            while (hasNext()) {
                protocol(array.size() < 200)
                array.add(value(depth + 1))
            }
            endArray()
            array
        }
        JsonToken.STRING -> JsonPrimitive(nextString())
        JsonToken.BOOLEAN -> JsonPrimitive(nextBoolean())
        JsonToken.NUMBER -> JsonPrimitive(
            nextString().toLongOrNull()?.takeIf { it in 0..MAX_SAFE_INTEGER } ?: fail(Problem.PROTOCOL),
        )
        else -> fail(Problem.PROTOCOL)
    }
}

internal fun <T> JsonElement.read(decode: Wire.() -> T): T {
    if (!isJsonObject) fail(Problem.PROTOCOL)
    val fields = Wire(asJsonObject)
    return fields.decode().also { fields.finish() }
}

/** Fields are consumed once; no unknown properties, explicit nulls or default type conversions. */
internal class Wire(private val fields: JsonObject) {
    fun finish() = protocol(fields.size() == 0)
    private fun field(key: String): JsonElement = fields.remove(key) ?: fail(Problem.PROTOCOL)
    private fun primitive(key: String) = field(key) as? JsonPrimitive ?: fail(Problem.PROTOCOL)

    fun text(key: String, min: Int = 0, max: Int = Int.MAX_VALUE): String {
        val value = primitive(key)
        protocol(value.isString && value.asString.length in min..max)
        return value.asString
    }

    fun label(key: String, max: Int = 160) = text(key, 1, max).also {
        protocol(it.none(Char::isISOControl))
    }

    fun id(key: String) = text(key).also { protocol(reference.matches(it)) }
    fun uuid(key: String) = text(key).also { protocol(uuid.matches(it)) }
    fun opaque(key: String) = text(key).also { protocol(opaquePattern.matches(it)) }
    fun handle() = text("handle").also { protocol(handlePattern.matches(it)) }

    fun long(key: String, min: Long = 0): Long {
        val value = primitive(key)
        protocol(value.isNumber && value.asLong in min..MAX_SAFE_INTEGER)
        return value.asLong
    }

    fun count(key: String) = long(key).also { protocol(it <= Int.MAX_VALUE) }.toInt()
    fun flag(key: String): Boolean {
        val value = primitive(key)
        protocol(value.isBoolean)
        return value.asBoolean
    }

    fun <T> optional(key: String, get: (String) -> T): T? = if (fields.has(key)) get(key) else null
    fun <T> obj(key: String, read: Wire.() -> T): T = field(key).read(read)
    fun <T> list(key: String, max: Int = 50, read: Wire.() -> T): List<T> {
        val array = field(key) as? JsonArray ?: fail(Problem.PROTOCOL)
        protocol(array.size() <= max)
        return array.map { it.read(read) }
    }

    inline fun <reified E : Enum<E>> enum(key: String): E {
        val value = text(key)
        return enumValues<E>().firstOrNull { it.name.lowercase() == value } ?: fail(Problem.PROTOCOL)
    }
}
