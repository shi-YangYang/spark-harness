import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import {
  DisclosureRow, IconMailReadOutlineRegular, IconSendOutlineRegular, IconUsersOutlineRegular, InspectButton,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Identity } from '../FriendIdentity.tsx'
import { friendToolInput, friendToolProgress } from './friend-tool-progress.ts'

export function FriendTool(props: ToolCallViewProps) {
  const { toolName, phase, useDisclosure, inspect } = props
  const { expanded, toggle } = useDisclosure()
  const open = expanded && phase !== 'preparing'
  const progress = friendToolProgress(toolName, props)
  const result = props.phase === 'result' ? props.block : undefined
  const Icon = toolName === 'list_friends' ? IconUsersOutlineRegular
    : toolName === 'ask_friend_agent' ? IconSendOutlineRegular : IconMailReadOutlineRegular

  return <div className="spark-friend-tool" data-tool={toolName} data-phase={phase}
    data-tone={progress.tone} data-inspect-scope aria-live="polite" aria-relevant="text">
    <DisclosureRow icon={<Icon size={14} />} title={progress.title} running={phase !== 'result'}
      rowClassName="spark-tool-row" titleClassName="spark-tool-title"
      expandable={phase !== 'preparing'} open={open} onToggle={toggle} expandOnRowClick>
      {open && <>
        <div className="spark-friend-tool-details" tabIndex={0} role="region" aria-label="调用详情" aria-live="off">
          {progress.friends && <ul className="spark-tool-friends">
            {progress.friends.map(friend => <li key={friend.handle} className="spark-row">
              <Identity user={friend} />
              {friend.canAsk !== undefined && <span className="spark-subtle">
                {friend.canAsk ? '当时可联系' : '当时未授权'}
              </span>}
            </li>)}
          </ul>}
          {(progress.question || progress.reply) && <dl className="spark-tool-dialogue">
            {progress.question && <><dt>提问</dt><dd dir="auto">{progress.question}</dd></>}
            {progress.reply && <><dt>回复</dt><dd dir="auto">{progress.reply}</dd></>}
          </dl>}
          {progress.note && <p>{progress.note}</p>}
          <details>
            <summary>原始记录</summary>
            <dl>
              <dt>工具</dt><dd>{toolName}{progress.taskId && ' · 任务 #' + progress.taskId}</dd>
              <dt>输入</dt><dd>{friendToolInput(props) || '未记录'}</dd>
              {result && <>
                <dt>结果</dt><dd>{result.content?.map(part =>
                  part.type === 'text' ? part.text : JSON.stringify(part)).join('\n') || '未记录'}</dd>
                {result.error && <><dt>错误</dt><dd>{JSON.stringify(result.error)}</dd></>}
              </>}
            </dl>
          </details>
        </div>
        {inspect && <InspectButton label="检查轨迹" onClick={inspect} />}
      </>}
    </DisclosureRow>
  </div>
}
