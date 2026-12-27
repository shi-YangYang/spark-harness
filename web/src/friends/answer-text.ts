export const fenceStart = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/
export const marker = /^(#{1,6}|[-*>])[ \t]+(?=\S)/
export const spans = /(?<![\\`])(`+)([^`\r\n]+)\1(?!`)|(?<![\\*])\*\*(?!\s)([^*\r\n]+)(?<!\s)\*\*(?!\*)/g

// Match the same complete inline spans as the renderer before looking for pipes.
// An unmatched marker makes the cell boundary ambiguous: keep the original text.
const tokens = new RegExp(spans.source + '|' + /\\[\\|]|\||`|\*\*/.source, 'g')
const divider = /^:?-{3,}:?$/

function cells(line: string) {
  if (/^ {4}|^ {0,3}\t/.test(line)) return
  const text = line.trim()
  const values: string[] = []
  let start = 0
  let cell = ''
  for (const match of text.matchAll(tokens)) {
    const [token, ticks, , bold] = match
    if (ticks || bold || token === '\\\\') continue
    if (token === '`' || token === '**') return
    cell += text.slice(start, match.index)
    start = match.index + token.length
    if (token === '\\|') cell += '|'
    else if (match.index) {
      values.push(cell.trim())
      cell = ''
    }
  }
  if (cell || start < text.length) values.push((cell + text.slice(start)).trim())
  return values
}

export function answerTable(lines: string[], start: number) {
  if (start + 2 >= lines.length || !lines[start].includes('|')
    || marker.test(lines[start]) || fenceStart.test(lines[start]) || !/^[-:| \t]+$/.test(lines[start + 1])) return
  const rules = cells(lines[start + 1])
  if (!rules || rules.length < 2 || rules.length > 12 || !rules.every(cell => divider.test(cell))) return
  const header = cells(lines[start])
  if (!header || header.length !== rules.length || header.some(cell => !cell || divider.test(cell))) return

  // Validate the entire run before rendering. A short row must not shift values
  // into the wrong columns; very dense answers stay cheap as ordinary text.
  const rows: string[][] = []
  let end = start + 2
  while (end < lines.length && lines[end].includes('|') && !fenceStart.test(lines[end])) {
    const row = cells(lines[end])
    if (!row || row.length !== header.length || row.every(cell => !cell || divider.test(cell))) return
    rows.push(row)
    if (rows.length * header.length > 512) return
    end++
  }
  if (!rows.length) return
  const align = rules.map(rule => rule.endsWith(':')
    ? rule.startsWith(':') ? 'center' : 'right'
    : rule.startsWith(':') ? 'left' : 'start')
  return { header, rows, align, end }
}
