const DAY_MS = 86_400_000;

export function parseHHMM(value: string, field = 'time'): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) throw new Error(`${field} must be HH:MM (24h), got "${value}"`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/** 指定时区下，now 对应当天已经过去的毫秒数（保留毫秒精度）。 */
export function localTimeOfDayMs(now: number, timeZone: string): number {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(new Date(now));
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const hour = get('hour') % 24; // 某些 ICU 版本把午夜格式化成 24
  return ((hour * 60 + get('minute')) * 60 + get('second')) * 1000 + (now % 1000 + 1000) % 1000;
}

/** 指定时区下的 HH:mm 字符串，用于模板变量 {{time}}。 */
export function localHHMM(now: number, timeZone: string): string {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(new Date(now));
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/**
 * 如果 now 处于免打扰时段（可跨午夜），返回距离时段结束的毫秒数；否则返回 0。
 * start === end 视为未启用免打扰。
 */
export function quietWaitMs(now: number, start: string, end: string, timeZone: string): number {
  const startMs = parseHHMM(start, 'quietStart') * 60_000;
  const endMs = parseHHMM(end, 'quietEnd') * 60_000;
  if (startMs === endMs) return 0;
  const cur = localTimeOfDayMs(now, timeZone);
  const inQuiet = startMs < endMs
    ? cur >= startMs && cur < endMs
    : cur >= startMs || cur < endMs;
  if (!inQuiet) return 0;
  return cur >= startMs ? DAY_MS - cur + endMs : endMs - cur;
}

export function secondsSince(now: number, then: number): number {
  return (now - then) / 1000;
}
