// Only service-generated notices pass through this boundary. Never inspect user or model content.
const endpoint = /(?:https?|wss?|file):\/\/|\b(?:\d{1,3}\.){3}\d{1,3}\b|\[[\da-f:]*:[\da-f:]+\]|\blocalhost\b|\b[\w.-]+\.[a-z]{2,}:\d+/i
const diagnostic = /SPARK_[A-Z0-9_]+|\b(?:E[A-Z]{4,}|[a-zA-Z]*Error:|[a-zA-Z]*Exception:)|\n\s*at\s|Failed to fetch/

export function serviceMessage(message: unknown, fallback: string): string {
  if (typeof message !== 'string' || !message.trim()) return fallback
  // Local revocation can be followed by a technical remote error. Keep the safety warning.
  const unconfirmed = /^本机授权已关闭，中转(删除好友|撤销授权)未确认。/.exec(message)
  if (unconfirmed) return '本机授权已关闭，' + unconfirmed[1] + '的结果尚未确认。请恢复连接后核对。'
  if (endpoint.test(message) || diagnostic.test(message)) return fallback
  if (message.includes('检查中转地址与网络')) return '无法连接更新服务，请检查网络后重试。'
  if (message.startsWith('无法连接中转服务') || message.startsWith('无法连接团队，')) return '无法连接 Spark，请检查网络后重试。'
  if (message.startsWith('钉钉登录地址与团队中转不匹配')) return '钉钉登录配置不匹配，请联系管理员。'
  if (message.includes('发行公钥')) return message.includes('校验失败') || message.includes('签名无效')
    ? '更新包验证失败，无法安装。请联系管理员。' : '在线更新不可用，请联系管理员获取新版。'
  return message.replace('此工作台不支持中转私有 CA', '当前版本不支持服务所用的证书')
    .replace('整应用', '桌面应用').replace('请先升级中转服务', '请联系管理员升级服务')
    .replace('中转服务', '服务').replace('中转', '服务端')
}
