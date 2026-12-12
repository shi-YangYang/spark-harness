import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'

const brand = 'spark-harness'

function BrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return <img src="/spark.svg" width={size} height={size} alt="" />
}

// The distributed DocumentTitle uses a build-time name, even after tapIndex.
// Change only that final product segment, never the session's own title.
function brandTitle() {
  const title = document.querySelector('title')
  if (!title) return
  const update = () => {
    const next = document.title.replace(/(^| — )DeepSeek Harness$/, '$1' + brand)
    if (next !== document.title) document.title = next
  }
  const observer = new MutationObserver(update)
  observer.observe(title, { childList: true })
  update()
  return () => observer.disconnect()
}

export const inject = ['slots']

export function apply(ctx: Context) {
  ctx.effect(brandTitle, 'spark-harness: document title')
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register({ name: 'sidebar.brand.mark' }, BrandMark))
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register({ name: 'sidebar.brand.name' }, () => brand))
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark' }, BrandMark))
}
