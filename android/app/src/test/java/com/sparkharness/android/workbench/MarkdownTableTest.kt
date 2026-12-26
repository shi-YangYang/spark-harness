package com.sparkharness.android.workbench

import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import com.sparkharness.android.ui.Block
import com.sparkharness.android.ui.markdownBlocks
import com.sparkharness.android.ui.markdownPreview
import com.sparkharness.android.ui.renderCell
import org.junit.Assert.*
import org.junit.Test

class MarkdownTableTest {
    private val start = "项目 | 负责人 | 日期\n:--- | :---: | ---:"
    private val schedule = "$start\n**上线** | 小雨 | 周五\n材料核查 | 林夏 | 周三\n`QA` | 小北 | 周四"

    @Test fun aScheduleBetweenParagraphsKeepsCellStylesAlignmentAndSource() {
        val blocks = markdownBlocks("计划\n\n$schedule\n\n请确认。\n$schedule")
        assertEquals(listOf("计划", schedule, "请确认。", schedule), blocks.map { it.text })
        val table = blocks[1].table!!
        assertEquals(blocks.last().table, table)
        assertEquals(listOf("项目", "负责人", "日期"), table.header)
        assertEquals(listOf(TextAlign.Left, TextAlign.Center, TextAlign.Right), table.align)
        assertEquals(listOf("材料核查", "林夏", "周三"), table.rows[1])
        val bold = renderCell(table.rows.first()[0])
        assertEquals("上线", bold.text)
        assertEquals(FontWeight.Bold, bold.spanStyles.single().item.fontWeight)
        val code = renderCell(table.rows.last()[0])
        assertEquals("QA", code.text)
        assertEquals(FontFamily.Monospace, code.spanStyles.single().item.fontFamily)
    }

    @Test fun escapedAndFormattedPipesStayInTheirCellsAndEmptyValuesDoNotShiftColumns() {
        val text = "| A\\|B | C | D |\n| --- | --- | --- |\n| ``a|b`` | | **x|y** |\n| a\\|b | q | |"
        val table = markdownBlocks(text).single().table!!
        assertEquals("A|B · C · D", markdownPreview("\n$text"))
        assertEquals(TextAlign.Start, table.align.first())
        assertEquals(listOf("``a|b``", "", "**x|y**"), table.rows.first())
        assertEquals(listOf("a|b", "q", ""), table.rows.last())
        assertEquals("a|b", renderCell("**`a|b`**").text)
        assertEquals("> 文字", renderCell("> 文字").text)
    }

    @Test fun codeExamplesIncludingLiveAndUnsupportedFencesNeverBecomeTables() {
        val live = "````md\n$schedule\n```\n$schedule"
        val code = Block("$schedule\n```\n$schedule", "md")
        assertEquals(listOf(code), markdownBlocks(live))
        val done = markdownBlocks("$live\n````\n$schedule")
        assertEquals(code, done.first())
        assertNotNull(done.last().table)
        for (sample in listOf("~~~md\n$schedule\n~~~", "```text/plain\n$schedule\n```")) {
            assertEquals(listOf(Block(sample)), markdownBlocks(sample))
        }
    }

    @Test fun ambiguousOrIncompleteRunsRemainIntactIncludingTheLastPartialRow() {
        for (text in listOf(
            "foo | bar", start, "$start\n| 只有一格 |", "$schedule\n| 少 | 一列 |",
            "A|B\n---|--\na|b", "A|B\n---|---|---\na|b|c", "|A||\n---|---\na|b",
            "    $schedule", "# $schedule", "$start\n| | | |", "$start\n| --- | --- | --- |",
            "$start\n`未闭合 | 小北 | 周一", "$start\n**未闭合 | 小北 | 周一",
        )) assertEquals(text, listOf(Block(text)), markdownBlocks(text))
    }

    @Test fun denseTablesFallBackAsAWholeOnlyBeyondTheColumnOrDataCellLimit() {
        fun grid(columns: Int, rows: Int): String {
            fun row(value: String) = List(columns) { value }.joinToString("|")
            return (listOf(row("列"), row("---")) + List(rows) { row("值") }).joinToString("\n")
        }
        assertNotNull(markdownBlocks(grid(12, 1)).single().table)
        assertEquals(256, markdownBlocks(grid(2, 256)).single().table!!.rows.size)
        for (text in listOf(grid(13, 1), grid(2, 257))) {
            assertEquals(listOf(Block(text)), markdownBlocks(text))
            assertEquals(text.substringBefore('\n'), markdownPreview(text))
        }
    }
}
