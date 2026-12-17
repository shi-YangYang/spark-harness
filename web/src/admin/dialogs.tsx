import * as Dialog from '@radix-ui/react-alert-dialog'
import { type ReactNode, useRef } from 'react'
import { Icon } from './icons.tsx'

// The trigger can be in a table row that disappears when an action succeeds.
function useReturnFocus() {
  const trigger = useRef(document.activeElement)
  return (event: Event) => {
    event.preventDefault()
    const target = trigger.current
    if (target instanceof HTMLElement && target.isConnected && !target.matches(':disabled')) target.focus()
    else document.querySelector<HTMLElement>('main h1')?.focus()
  }
}

export function Drawer({ title, children, footer, busy, close, submit }: {
  title: string; children: ReactNode; footer: ReactNode; busy: string; close(): void; submit?(): void
}) {
  const returnFocus = useReturnFocus()
  const panel = useRef<HTMLElement>(null)
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) close() }}>
    <Dialog.Portal>
      <Dialog.Content className="veil sheet" role="dialog" aria-describedby={undefined}
        onOpenAutoFocus={event => {
          event.preventDefault()
          const field = panel.current?.querySelector<HTMLElement>('[data-initial]')
          ;(field ?? panel.current?.querySelector('h2'))?.focus()
        }}
        onCloseAutoFocus={returnFocus}
        onClick={event => { if (!busy && event.target === event.currentTarget) close() }}>
        <section ref={panel} className="drawer" aria-busy={!!busy}>
          <header>
            <Dialog.Title tabIndex={-1}>{title}</Dialog.Title>
            <Dialog.Cancel className="icon-button plain" aria-label="关闭" disabled={!!busy}>
              <Icon name="close" size={20} />
            </Dialog.Cancel>
          </header>
          <form autoComplete="off" onSubmit={event => { event.preventDefault(); submit?.() }}>
            <div className="drawer-body">{children}</div>
            <footer className="drawer-footer">{footer}</footer>
          </form>
        </section>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

export function Confirm({ title, description, label, danger, cancel, confirm }: {
  title: string; description: string; label: string; danger?: boolean; cancel(): void; confirm(): void
}) {
  const returnFocus = useReturnFocus()
  return <Dialog.Root open onOpenChange={open => { if (!open) cancel() }}>
    <Dialog.Portal>
      <Dialog.Content className="veil prompt" onCloseAutoFocus={returnFocus}>
        <section className="question">
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description>{description}</Dialog.Description>
          <footer className="buttons">
            <Dialog.Cancel>取消</Dialog.Cancel>
            <Dialog.Action className={danger ? 'destructive' : 'primary'} onClick={confirm}>{label}</Dialog.Action>
          </footer>
        </section>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
