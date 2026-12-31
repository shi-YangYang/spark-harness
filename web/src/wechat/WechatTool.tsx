import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import {
  DisclosureRow, IconDownloadOutlineRegular, IconEditOutlineRegular, IconSearchOutlineRegular,
  IconSendOutlineRegular, InspectButton,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { wechatToolProgress } from './wechat-tool-progress.ts'

// Only for hosts without the trajectory inspector, after an explicit click.
function rawRecord({ block, phase, toolName }: ToolCallViewProps) {
  if (phase === 'preparing') return
  if (phase === 'start') return toolName + '\n' + block.argsRaw
  return [toolName, block.call?.argsRaw, ...block.content.map(part => part.type === 'text' ? part.text : JSON.stringify(part)),
    JSON.stringify(block.error)].filter(Boolean).join('\n')
}

export function WechatTool(props: ToolCallViewProps) {
  const { toolName, phase, useDisclosure, inspect } = props
  const { expanded, toggle } = useDisclosure()
  const open = !inspect && expanded && phase !== 'preparing'
  const progress = wechatToolProgress(toolName, props)
  const Icon = progress.kind === 'send' ? IconSendOutlineRegular
    : progress.kind === 'download' ? IconDownloadOutlineRegular
    : progress.kind === 'query' ? IconSearchOutlineRegular : IconEditOutlineRegular

  return <div className="spark-wechat-tool" data-phase={phase} data-tone={progress.tone}
    data-inspect-scope aria-live="polite" aria-relevant="text">
    <DisclosureRow icon={<Icon size={14} />} title={progress.title} running={phase !== 'result'}
      rowClassName="spark-wechat-row" titleClassName="spark-wechat-title"
      expandable={false} open={open} onToggle={toggle}
      headerAccessory={phase !== 'preparing' && <InspectButton className="spark-wechat-inspect"
        label={inspect ? '检查轨迹' : open ? '收起原始记录' : '查看原始记录'} onClick={inspect ?? toggle} />}>
      {open && <pre aria-live="off" tabIndex={0}>{rawRecord(props)}</pre>}
    </DisclosureRow>
  </div>
}
