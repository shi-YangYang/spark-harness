package com.sparkharness.android.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal data class Block(val text: String, val language: String? = null)

private val fence = Regex("""(`{3,})[ \t]*([A-Za-z0-9_.+#-]*)""")

internal fun markdownBlocks(source: String): List<Block> {
    val blocks = mutableListOf<Block>()
    val lines = source.lines()
    var plainStart = 0
    fun plain(end: Int) {
        val text = lines.subList(plainStart, end).joinToString("\n")
        if (text.isNotBlank()) blocks += Block(text)
    }
    var index = 0
    while (index < lines.size) {
        val opening = index++
        val (ticks, language) = fence.matchEntire(lines[opening].trim())?.destructured ?: continue
        while (index < lines.size) {
            val line = lines[index].trim()
            if (line.length >= ticks.length && line.all { it == '`' }) break
            index++
        }
        val code = lines.subList(opening + 1, index).joinToString("\n")
        if (index < lines.size) index++
        // Keep empty samples and lone fences literal until there is actual code to show.
        if (code.isBlank()) continue
        plain(opening)
        blocks += Block(code, language)
        plainStart = index
    }
    plain(lines.size)
    return blocks
}

// Plain spans only: no WebView, URL handler, HTML or remote image fetching.
private val inline = Regex("""\*\*([^*\n]+)\*\*|(?<![\\`])(`+)(\s*[^`\s][^`\n]*)\2(?!`)""")
private val heading = Regex("""^(#{1,6})\s+""")

// A snapshot can stop mid-span. Only remove unambiguous pairs on the first readable line.
internal fun markdownPreview(source: String): String {
    val lines = source.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.iterator()
    if (!lines.hasNext()) return ""
    val first = lines.next()
    if (fence.matches(first) && lines.hasNext()) return lines.next()
    val line = if (first.length > 1 && first[0] in "-*>" && first[1].isWhitespace()) {
        first.drop(2).trimStart()
    } else first.replaceFirst(heading, "")
    return inline.replace(line) { span ->
        val marker = span.value.first()
        val before = line.getOrNull(span.range.first - 1)
        val bold = span.groupValues[1]
        when {
            before == '\\' || before == marker || line.getOrNull(span.range.last + 1) == marker -> span.value
            bold.isEmpty() -> span.groupValues[3]
            bold.first().isWhitespace() || bold.last().isWhitespace() -> span.value
            else -> bold
        }
    }
}

private fun render(source: String) = buildAnnotatedString {
    source.lineSequence().forEachIndexed { index, raw ->
        if (index > 0) append('\n')
        val header = heading.find(raw)
        val line = when {
            header != null -> raw.drop(header.value.length)
            raw.startsWith("- ") || raw.startsWith("* ") -> "• " + raw.drop(2)
            raw.startsWith("> ") -> "┃ " + raw.drop(2)
            else -> raw
        }
        if (header != null) pushStyle(SpanStyle(fontWeight = FontWeight.Bold, fontSize = 18.sp))
        var cursor = 0
        for (segment in inline.findAll(line)) {
            append(line.substring(cursor, segment.range.first))
            val bold = segment.groupValues[1]
            if (bold.isNotEmpty()) withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(bold) }
            else withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(segment.groupValues[3]) }
            cursor = segment.range.last + 1
        }
        append(line.substring(cursor))
        if (header != null) pop()
    }
}

@Composable
internal fun Markdown(source: String) {
    val blocks = remember(source) { markdownBlocks(source) }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        for (block in blocks) {
            if (block.language == null) {
                Text(remember(block.text) { render(block.text) }, style = type.bodyLarge)
            } else {
                Surface(Modifier.fillMaxWidth(), shape = shape.medium, color = ink.surfaceContainerLow) {
                    Column(Modifier.padding(start = 14.dp, end = 6.dp, bottom = space)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Label(block.language.ifEmpty { "代码" }, Modifier.weight(1f))
                            Copy(block.text, "复制代码")
                        }
                        Text(
                            block.text, Modifier.horizontalScroll(rememberScrollState()).padding(end = 8.dp),
                            style = type.bodyMedium, fontFamily = FontFamily.Monospace,
                        )
                    }
                }
            }
        }
    }
}
