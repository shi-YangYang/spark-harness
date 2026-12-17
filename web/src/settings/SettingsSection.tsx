import type { ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'

// The host reuses one scrollport between sections. Align on mount, not on draft or report updates.
function revealSection(section: HTMLDivElement | null) {
  section?.scrollIntoView({ block: 'start', inline: 'nearest' })
}

export function SettingsSection({ className, title, action, children }: {
  className: string
  title: string
  action?: ReactNode
  children: ReactNode
}) {
  return <div ref={revealSection} className={'spark-stack ' + className}>
    <div className="spark-row">
      <h2 className="spark-grow">{title}</h2>
      {action}
    </div>
    {children}
  </div>
}

export function ConfirmSettingsChange({ title, description, label, close, confirm, destructive = true }: {
  title: string
  description: string
  label: string
  destructive?: boolean
  close: () => void
  confirm: () => void
}) {
  return <Modal open title={title} closeLabel="关闭" tone={destructive ? 'warning' : undefined} onClose={close}
    className="spark-modal spark-settings-confirm" contentClassName="spark-scroll" description={description}
    footer={<>
      <Button data-modal-autofocus="" onClick={close}>取消</Button>
      <Button variant="primary" className={destructive ? 'spark-danger' : undefined}
        onClick={() => { close(); confirm() }}>{label}</Button>
    </>} />
}
