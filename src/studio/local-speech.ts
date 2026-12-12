import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { SpeechSynthesisError, type SynthesisInput } from '@deepseek-ai/dsh-text-to-speech'

const run = promisify(execFile)
const say = '/usr/bin/say'
const systemVoice = 'macOS'
const rate = 22050

// macOS inserts a variable-length filler chunk between fmt and data.
function pcm(wave: Buffer) {
  for (let pos = 12; pos + 8 <= wave.length;) {
    const size = wave.readUInt32LE(pos + 4)
    const start = pos + 8
    if (wave.toString('ascii', pos, pos + 4) === 'data' && size > 0 && size % 2 === 0 && start + size <= wave.length) {
      return wave.subarray(start, start + size)
    }
    pos = start + size + size % 2
  }
  throw new Error('Missing PCM samples')
}

async function render({ text, voice }: SynthesisInput, signal: AbortSignal) {
  signal.throwIfAborted()
  const dir = await mkdtemp(join(tmpdir(), 'spark-speech-'))
  try {
    signal.throwIfAborted()
    const file = join(dir, 'reading.wav')
    const args = ['-o', file, '--file-format=WAVE', '--data-format=LEI16@' + rate, '--channels=1']
    if (voice !== systemVoice) args.push('-v', voice)
    const rendering = run(say, [...args, '-f', '-'], { env: { LANG: 'en_US.UTF-8' }, signal, timeout: 30000 })
    // Only stdin carries the text. Prevent embedded [[...]] speech commands, including long silences.
    rendering.child.stdin?.on('error', () => rendering.child.kill())
    rendering.child.stdin?.end(text.replace(/[[\]\p{Cc}]/gu, ' '))
    await rendering
    return pcm(await readFile(file, { signal }))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Mounted only with the native read-aloud bundle. Reuse its vacant default slot so its voice stays editable. */
export async function localSpeech(ctx: Context) {
  if (process.platform !== 'darwin' || !existsSync(say)) return
  const service = ctx.textToSpeech
  const { selected, providers } = service.snapshot()
  if (selected !== 'deepseek-tts' || providers.some(provider => provider.id === selected)) return
  const { stdout } = await run(say, ['-v', '?'], { env: { LANG: 'en_US.UTF-8' }, timeout: 5000 })
  const voices = new Set([systemVoice])
  for (const line of stdout.split('\n')) {
    const name = /^(.+?)\s+[a-z]{2,3}_[A-Z]{2}\s+#/u.exec(line)?.[1]
    if (name) voices.add(name)
  }
  ctx.effect(() => service.register({
    info: {
      id: selected, name: 'macOS', location: 'host-local', voices: [...voices],
      audio: { encoding: 'pcm-s16le', sampleRate: rate }, maxCharacters: 300,
    },
    async *synthesize(input, signal) {
      try {
        yield await render(input, signal)
      } catch {
        signal.throwIfAborted()
        throw new SpeechSynthesisError('service-error', 'macOS speech synthesis failed')
      }
    },
  }), 'spark-harness: macOS read aloud')
}
