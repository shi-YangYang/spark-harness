import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown } from 'lucide-react'
import { Button } from '../ui.tsx'

/** Stick to the latest message unless the reader has moved up to inspect history. */
export function Feed({ children, first, last, onSeen }: {
  children: ReactNode; first?: number; last?: number; onSeen?: () => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const position = useRef<{ height: number; top: number; first?: number } | null>(null)
  const [away, setAway] = useState(false)
  const pinned = useRef(true)
  const seen = useRef(onSeen)

  useLayoutEffect(() => { seen.current = onSeen })

  useLayoutEffect(() => {
    const node = scroller.current!
    const previous = position.current
    if (previous?.first && first && first < previous.first) {
      node.scrollTop = previous.top + node.scrollHeight - previous.height
    } else if (pinned.current || !previous?.first) {
      node.scrollTop = node.scrollHeight
    }
    position.current = { top: node.scrollTop, height: node.scrollHeight, first }
    if (pinned.current && !document.hidden) seen.current?.()
  }, [first, last])

  useLayoutEffect(() => {
    const node = scroller.current!
    const observer = new ResizeObserver(() => {
      if (pinned.current) node.scrollTop = node.scrollHeight
      if (position.current) position.current.height = node.scrollHeight
    })
    const visible = () => { if (!document.hidden && pinned.current) seen.current?.() }
    document.addEventListener('visibilitychange', visible)
    observer.observe(body.current!)
    observer.observe(node)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', visible)
    }
  }, [])

  return <div className="feed-frame">
    <div className="feed" ref={scroller} onScroll={event => {
      const node = event.currentTarget
      const near = node.scrollHeight - node.scrollTop - node.clientHeight < 48
      pinned.current = near
      position.current = { top: node.scrollTop, height: node.scrollHeight, first }
      setAway(!near)
      if (near && !document.hidden) seen.current?.()
    }}>
      <div className="feed-body column" role="log" ref={body} aria-label="对话内容">{children}</div>
    </div>
    {away && <Button size="icon" variant="outline" className="jump" aria-label="回到最新消息"
      onClick={() => { scroller.current!.scrollTop = scroller.current!.scrollHeight }}><ArrowDown /></Button>}
  </div>
}
