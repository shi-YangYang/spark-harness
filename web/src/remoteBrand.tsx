import { useSyncExternalStore, type ComponentType } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteConnectionContentProps } from '@deepseek-ai/dsh-client-remote-connection/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'

type Props = RemoteConnectionContentProps & PropsLocale<'remoteConnection'>

/** The built-in panel owns every control, hook and translation except the product name in its introduction. */
export function remoteBrand(ctx: Context, brand: string) {
  const name = 'settings.remoteConnection.content'
  const subscribe = (listener: () => void) => ctx.slots.subscribe(name, listener)
  // This slot is declared before the web plugin contributes its default occupant.
  const original = () => ctx.slots.entries(name).find(entry =>
    (entry.options.priority ?? 0) === 0 && entry.locale === 'remoteConnection')?.component as ComponentType<Props> | undefined

  ctx.slots.inject(name, () => ctx.slots.register({ name, priority: -1, locale: 'remoteConnection' },
    function RemoteSettings(props: Props) {
      const Original = useSyncExternalStore(subscribe, original)
      if (!Original) return null
      return <Original {...props} t={(key, params) => {
        const text = props.t(key, params)
        return key === 'addressDescription' ? text.replace('DeepSeek Harness', brand) : text
      }} />
    }))
}
