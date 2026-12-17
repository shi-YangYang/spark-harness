import { formatPersona } from '../plugins/vendor/personal/format.ts'

export const personalBrand = '你是 spark-harness 个人助手。'
export const personalStyleVariable = 'spark_personal_style'

/** A saved preset contains only this placeholder, never the explicit launch text. */
export function personalTemplate(prefix = personalBrand) {
  return prefix + '\n{{' + personalStyleVariable + '}}'
}

type PersonalContext = {
  session?: { header: { cwd?: string } }
  modelSelection?: { provider: string; model: string }
}

/** Only SPARK_PERSONA is used; leave any retired local override untouched. */
export function launchStyle(prompt: string) {
  const template = formatPersona(prompt)
  return ({ session, modelSelection }: PersonalContext) => {
    if (!session || !template) return ''
    const values = { cwd: session.header.cwd, provider: modelSelection?.provider, model: modelSelection?.model }
    return template.replace(/\{\{(cwd|provider|model)\}\}/g,
      (token, name: keyof typeof values) => values[name] ?? token)
  }
}
