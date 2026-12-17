export const handleFormat = '账号限 3–32 位英文字母、数字、_ 或 -，开头可加一个 @。'
export const pattern = '\\s*@?[a-zA-Z0-9_\\-]{3,32}\\s*'
const fullHandle = new RegExp('^' + pattern + '$')

export function accountHandle(input: string) {
  return fullHandle.test(input) ? input.trim().replace(/^@/, '').toLowerCase() : ''
}
