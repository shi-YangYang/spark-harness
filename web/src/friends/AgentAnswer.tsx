import { memo, type ReactNode } from 'react'
import { answerTable, fenceStart, marker, spans } from './answer-text.ts'

// A reply is text from another account. No HTML, URL handling or host Markdown
// components: even displaying an image would disclose that a message was read.
const opening = /^ {0,3}(`{3,})[ \t]*(?:[\w.+#-]+[ \t]*)?$/
const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

export function answerPreview(text: string) {
  const [first, next] = text.trimStart().split(/[\r\n]+/, 2)
  if (opening.test(first) && next?.trim()) return next
  if (first.includes('|')) {
    const lines = text.split(/\r\n?|\n/)
    const table = answerTable(lines, lines.findIndex(line => !!line.trim()))
    if (table) return table.header.map(cell => cell.replace(spans, '$2$3')).join(' · ')
  }
  return first.replace(marker, '').replace(spans, '$2$3')
}

function inline(text: string): ReactNode {
  const parts: ReactNode[] = []
  let cursor = 0
  for (const match of text.matchAll(spans)) {
    const [token, ticks, code, bold] = match
    const start = match.index
    if (cursor < start) parts.push(text.slice(cursor, start))
    // Code is always literal. Bold may contain inline code but never another '*'.
    parts.push(ticks ? <code key={start}>{code}</code> : <strong key={start}>{inline(bold)}</strong>)
    cursor = start + token.length
  }
  if (!cursor) return text
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

export const AgentAnswer = memo(function AgentAnswer({ text }: { text: string }) {
  const blocks: ReactNode[] = []
  const lines = text.split(/\r\n?|\n/)
  let plain = 0
  function paragraph(end: number) {
    // Use the gap between blocks for separator lines, not for newlines inside prose.
    while (plain < end && !lines[plain].trim()) plain++
    while (plain < end && !lines[end - 1].trim()) end--
    if (plain < end) blocks.push(<div key={plain}>{inline(lines.slice(plain, end).join('\n'))}</div>)
  }

  for (let i = 0; i < lines.length;) {
    const start = i
    const line = lines[i++]
    const fence = fenceStart.exec(line)?.[1]
    const prefix = marker.exec(line)
    const table = answerTable(lines, start)
    if (!fence && !prefix && !table) continue
    paragraph(start)
    if (fence) {
      // Only a dedicated closing line at least as long as the opening fence
      // ends a sample. Keep unsupported, unclosed or empty samples literal.
      while (i < lines.length && !closing.exec(lines[i])?.[1].startsWith(fence)) i++
      const code = lines.slice(start + 1, i).join('\n')
      blocks.push(!opening.test(line) || i === lines.length || !code.trim()
        ? <div key={start}>{lines.slice(start, i + 1).join('\n')}</div>
        : <pre key={start}><code>{code}</code></pre>)
      i++
    } else if (table) {
      const { header, align, rows, end } = table
      blocks.push(<div key={start} className="spark-answer-table">
        <table>
          <thead><tr>{header.map((cell, col) =>
            <th key={col} scope="col" data-align={align[col]}>{inline(cell)}</th>)}</tr></thead>
          <tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, col) =>
            <td key={col} data-align={align[col]}>{inline(cell)}</td>)}</tr>)}</tbody>
        </table>
      </div>)
      i = end
    } else if (prefix) {
      const content = line.slice(prefix[0].length)
      if (prefix[1].startsWith('#')) {
        const Heading = prefix[1].length <= 2 ? 'h3' : 'h4'
        blocks.push(<Heading key={start}>{inline(content)}</Heading>)
      } else {
        const quote = prefix[1] === '>'
        const group = [content]
        while (i < lines.length) {
          const next = marker.exec(lines[i])
          if (!next || next[1].startsWith('#') || (next[1] === '>') !== quote) break
          group.push(lines[i++].slice(next[0].length))
        }
        blocks.push(quote ? <blockquote key={start}>{inline(group.join('\n'))}</blockquote>
          : <ul key={start}>{group.map((item, index) => <li key={index}>{inline(item)}</li>)}</ul>)
      }
    }
    plain = i
  }
  if (blocks.length) paragraph(lines.length)
  else {
    const body = inline(text)
    if (typeof body === 'string') return body
    blocks.push(<div key={0}>{body}</div>)
  }
  return <div className="spark-answer">{blocks}</div>
})
