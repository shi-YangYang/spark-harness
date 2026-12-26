package com.sparkharness.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

internal data class PipeTable(
    val header: List<String>,
    val rows: List<List<String>>,
    val align: List<TextAlign>,
)

private const val MAX_COLUMNS = 12
private const val MAX_DATA_CELLS = 512
internal val sampleStart = Regex("""^ {0,3}(`{3,}(?=[^`]*$)|~{3,})""")
private val marker = Regex("""^(#{1,6}|[-*>])[ \t]+(?=\S)""")
private val indent = Regex("""^ {4}|^ {0,3}\t""")
private val ruleLine = Regex("""[-:| \t]+""")
private val divider = Regex(""":?-{3,}:?""")

// As on desktop, only complete spans can protect pipes inside a cell. A stray
// marker makes the boundary ambiguous; leave the whole run as ordinary text.
internal val cellSpans = Regex("""(?<![\\*])\*\*(?!\s)([^*\r\n]+)(?<!\s)\*\*(?!\*)|(?<![\\`])(`+)([^`\r\n]+)\2(?!`)""")
private val tokens = Regex(cellSpans.pattern + """|\\[\\|]|\||`|\*\*""")

private fun cells(line: String): List<String>? {
    if (indent.containsMatchIn(line)) return null
    val text = line.trim()
    val result = mutableListOf<String>()
    val cell = StringBuilder()
    var start = 0
    for (match in tokens.findAll(text)) {
        val token = match.value
        when (token) {
            "`", "**" -> return null
            "|", "\\|" -> {
                cell.append(text, start, match.range.first)
                start = match.range.last + 1
                if (token == "\\|") cell.append('|')
                else if (match.range.first > 0) {
                    result += cell.toString().trim()
                    cell.clear()
                    if (result.size > MAX_COLUMNS) return null
                }
            }
        }
    }
    if (cell.isNotEmpty() || start < text.length) result += cell.append(text, start, text.length).toString().trim()
    return result
}

internal fun pipeTable(lines: List<String>, start: Int): PipeTable? {
    if (start + 2 >= lines.size || '|' !in lines[start] || !ruleLine.matches(lines[start + 1]) ||
        marker.containsMatchIn(lines[start]) || sampleStart.containsMatchIn(lines[start])) return null
    val rules = cells(lines[start + 1]) ?: return null
    if (rules.size !in 2..MAX_COLUMNS || !rules.all(divider::matches)) return null
    val header = cells(lines[start]) ?: return null
    if (header.size != rules.size || header.any { it.isEmpty() || divider.matches(it) }) return null

    val rows = mutableListOf<List<String>>()
    for (index in start + 2 until lines.size) {
        val line = lines[index]
        if ('|' !in line || sampleStart.containsMatchIn(line)) break
        if ((rows.size + 1) * rules.size > MAX_DATA_CELLS) return null
        val row = cells(line) ?: return null
        if (row.size != rules.size || row.all { it.isEmpty() || divider.matches(it) }) return null
        rows += row
    }
    if (rows.isEmpty()) return null
    return PipeTable(header, rows, rules.map {
        when {
            it.startsWith(':') && it.endsWith(':') -> TextAlign.Center
            it.endsWith(':') -> TextAlign.Right
            it.startsWith(':') -> TextAlign.Left
            else -> TextAlign.Start
        }
    })
}

@Composable
internal fun MarkdownTable(table: PipeTable) {
    val columns = table.header.size
    val rows = remember(table) { (listOf(table.header) + table.rows).map { row -> row.map(::renderCell) } }
    val body = type.bodyLarge
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        // Keep room for four full-width characters at the current font scale.
        // Only the grid scrolls, with one position shared by all rows.
        val minimum = with(LocalDensity.current) { body.fontSize.toDp() * 4 + 12.dp }
        val width = maxOf(maxWidth, minimum * columns)
        Column(
            Modifier.horizontalScroll(rememberScrollState()).width(width)
                .semantics { collectionInfo = CollectionInfo(rows.size, columns) },
        ) {
            rows.forEachIndexed { index, row ->
                if (index > 0) HorizontalDivider(color = ink.outlineVariant)
                Row(if (index == 0) Modifier.background(ink.surfaceContainerLow) else Modifier) {
                    row.forEachIndexed { column, cell ->
                        Text(
                            cell, Modifier.weight(1f).padding(horizontal = 6.dp, vertical = 4.dp).semantics {
                                collectionItemInfo = CollectionItemInfo(index, 1, column, 1)
                                if (index == 0) heading()
                            },
                            style = body, textAlign = table.align[column],
                            fontWeight = if (index == 0) FontWeight.SemiBold else null,
                        )
                    }
                }
            }
        }
    }
}
