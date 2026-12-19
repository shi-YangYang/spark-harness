import { useEffect, useState } from 'react'
import {
  IconLinkOutlineRegular, IconRemoteConnectionOutlineRegular, IconWindowOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SignedDevice } from '../../../src/shared/team.ts'
import { api, ApiError } from '../team.ts'

const unavailable = '暂时无法获取登录设备。'

function deviceRows(devices: SignedDevice[]) {
  const rows = devices.map(({ current, name, platform, online }) => {
    const kind = platform === 'Android' ? 'Android 手机' : platform === 'Desktop' ? '电脑' : platform
    const label = name || kind || '其他设备'
    const detail = kind && label !== kind && label !== kind + ' 电脑' ? kind : null
    return { current, platform, label, detail, online }
  })
  // Reserve the visible names first, including defaults and names like "书房（1）".
  for (const peers of Map.groupBy(rows, row => JSON.stringify([row.platform, row.current])).values()) {
    const names = Map.groupBy(peers, row => row.label)
    for (const [name, group] of names) {
      if (group.length < 2) continue
      let order = 1
      for (const row of group) {
        do { row.label = name + '（' + order++ + '）' } while (names.has(row.label))
      }
    }
  }
  return rows
}

function DeviceList({ devices }: { devices: SignedDevice[] }) {
  return <ul className="spark-device-list" aria-label="登录中的设备">
    {deviceRows(devices).map(({ current, platform, label, detail, online }, index) => {
      const Icon = platform === 'Android' ? IconRemoteConnectionOutlineRegular
        : platform ? IconWindowOutlineRegular : IconLinkOutlineRegular
      return <li key={index} className="spark-row">
        <Icon size={20} />
        <span className="spark-device-info">
          <span className="spark-grow"><bdi>{label}</bdi></span>
          {detail && <span className="spark-subtle">{detail}</span>}
          {current && <span className="spark-device-current">本机</span>}
        </span>
        <span className="spark-device-presence" data-online={online}>
          {online === undefined ? '状态未知' : online ? '在线' : '离线'}
        </span>
      </li>
    })}
  </ul>
}

// Only a visible, mounted settings section owns a refresh timer or an in-flight read.
export function SignedDevices({ connections }: { connections: number }) {
  const [result, setResult] = useState<SignedDevice[] | string>()
  useEffect(() => {
    let pending: AbortController | undefined
    let timer: number | undefined
    function stop() {
      window.clearTimeout(timer)
      pending?.abort()
    }
    async function load() {
      stop()
      if (document.hidden) return setResult(undefined)
      const { signal } = pending = new AbortController()
      let interval = 12_000
      try {
        const devices = await api('signedDevices', {}, signal)
        if (!signal.aborted) setResult(devices)
      } catch (error) {
        if (signal.aborted) return
        const unsupported = error instanceof ApiError && error.code === 'devices_unsupported'
        if (unsupported) interval = 60_000
        setResult(unsupported ? '请联系管理员升级服务后查看登录设备。' : unavailable)
      }
      if (!signal.aborted) timer = window.setTimeout(load, interval)
    }
    document.addEventListener('visibilitychange', load)
    void load()
    return () => {
      stop()
      document.removeEventListener('visibilitychange', load)
    }
  }, [connections])
  return Array.isArray(result) ? <DeviceList devices={result} />
    : <p role="status" className="spark-subtle">{result ?? '正在获取登录设备…'}</p>
}
