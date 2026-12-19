// Pure contract shared by the installer picker, relay and isolated release tooling.
export const ANDROID_PACKAGE = 'com.sparkharness.android'

export function androidVersionCode(version: string): number | undefined {
  if (!/^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,2})){2}$/.test(version)) return
  const [major, minor, patch] = version.split('.').map(Number)
  if (major <= 2099) return major * 1_000_000 + minor * 1000 + patch + 1
}
