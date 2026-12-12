import { Fragment } from 'react'
import { CopyButton } from '../ui.tsx'

const fence = '```'
const marker = /(`[^`\n]{1,300}`|\*\*[^*\n]{1,300}\*\*)/g

function prose(text: string) {
  return text.split(marker).map((word, index) => {
    if (!(index % 2)) return word
    return word.startsWith('`') ? <code key={index}>{word.slice(1, -1)}</code> :
      <strong key={index}>{word.slice(2, -2)}</strong>
  })
}

/** Render model output as inert text. Never load remote Markdown images or raw HTML. */
export function Article({ text }: { text: string }) {
  return <div className="article">{text.split(fence).map((part, index) => {
    if (!(index % 2)) return <Fragment key={index}>{prose(part)}</Fragment>
    const split = part.indexOf('\n')
    const language = split >= 0 ? part.slice(0, split).trim() : ''
    const content = part.slice(split + 1).replace(/\n$/, '')
    return <div key={index} className="code-block">
      <div className="flex spread"><small className="truncate">{language || '代码'}</small><CopyButton text={content} /></div>
      <pre>{content}</pre>
    </div>
  })}</div>
}
