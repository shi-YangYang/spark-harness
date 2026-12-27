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
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal data class Block(val text: String, val language: String? = null, val table: PipeTable? = null)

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
        val line = lines[opening]
        val sample = fence.matchEntire(line.trim())
        val ticks = sample?.groupValues?.get(1) ?: sampleStart.find(line)?.groupValues?.get(1)
        if (ticks == null) {
            val table = pipeTable(lines, opening) ?: continue
            var end = opening
            while (end > plainStart && lines[end - 1].isBlank()) end--
            plain(end)
            index = opening + 2 + table.rows.size
            blocks += Block(lines.subList(opening, index).joinToString("\n"), table = table)
            while (index < lines.size && lines[index].isBlank()) index++
            plainStart = index
            continue
        }
        while (index < lines.size) {
            val closing = lines[index].trim()
            if (closing.length >= ticks.length && closing.all { it == ticks.first() }) break
            index++
        }
        val end = index
        if (index < lines.size) index++
        // Unsupported fences still protect examples from table recognition.
        if (sample == null) continue
        val code = lines.subList(opening + 1, end).joinToString("\n")
        // Keep empty samples and lone fences literal until there is actual code to show.
        if (code.isBlank()) continue
        plain(opening)
        blocks += Block(code, sample.groupValues[2])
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
    val lines = source.lines()
    val start = lines.indexOfFirst { it.isNotBlank() }
    if (start < 0) return ""
    val first = lines[start].trim()
    if (fence.matches(first)) {
        lines.asSequence().drop(start + 1).firstOrNull { it.isNotBlank() }?.let { return it.trim() }
    }
    pipeTable(lines, start)?.let { table ->
        return table.header.joinToString(" · ") { cell ->
            cellSpans.replace(cell) { it.groupValues[1].ifEmpty { it.groupValues[3] } }
        }
    }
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

private fun AnnotatedString.Builder.appendInline(line: String, cell: Boolean = false) {
    val spans = if (cell) cellSpans else inline
    var cursor = 0
    for (segment in spans.findAll(line)) {
        append(line.substring(cursor, segment.range.first))
        val bold = segment.groupValues[1]
        if (bold.isNotEmpty()) withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
            if (cell && '`' in bold) appendInline(bold, cell = true) else append(bold)
        } else withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(segment.groupValues[3]) }
        cursor = segment.range.last + 1
    }
    append(line.substring(cursor))
}

internal fun renderCell(text: String) = buildAnnotatedString { appendInline(text, cell = true) }

internal fun renderMarkdown(source: String, scale: Float) = buildAnnotatedString {
    source.lineSequence().forEachIndexed { index, raw ->
        if (index > 0) append('\n')
        val header = heading.find(raw)
        val line = when {
            header != null -> raw.drop(header.value.length)
            raw.startsWith("- ") || raw.startsWith("* ") -> "• " + raw.drop(2)
            raw.startsWith("> ") -> "┃ " + raw.drop(2)
            else -> raw
        }
        if (header != null) pushStyle(SpanStyle(fontWeight = FontWeight.Bold, fontSize = 18.sp * scale))
        appendInline(line)
        if (header != null) pop()
    }
}

@Composable
internal fun Markdown(source: String) {
    val blocks = remember(source) { markdownBlocks(source) }
    val scale = textScale
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        for (block in blocks) {
            if (block.table != null) {
                MarkdownTable(block.table)
            } else if (block.language == null) {
                Text(remember(block.text, scale) { renderMarkdown(block.text, scale) }, style = type.bodyLarge)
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
