import { z } from 'zod';

/** 发送治理限额的完整结构；所有时间单位为毫秒。 */
export interface GovernorLimits {
  global: {
    perMinute: number;
    perHour: number;
    perDay: number;
    minGapMs: number;
    jitterMs: number;
  };
  private: {
    perHour: number;
    perDay: number;
    minIntervalMs: number;
    replyMinIntervalMs: number;
  };
  group: {
    perHour: number;
    perDay: number;
    minIntervalMs: number;
    replyMinIntervalMs: number;
    requireMention: boolean;
  };
  proactive: { perDay: number };
  window: {
    replyWindowMs: number;
    replyTtlMs: number;
    quietStart: string;
    quietEnd: string;
    timezone: string;
  };
  warmup: { days: number; curve: number[] };
  content: { maxChars: number };
  retry: { maxAttempts: number; backoffMs: number };
  pause: { baseMs: number; factor: number; maxMs: number; resetAfterMs: number };
  pacing: { typingBaseMs: number; typingPerCharMs: number; typingMinMs: number; typingMaxMs: number };
}

export const BUILTIN_PROFILES = ['cautious', 'balanced'] as const;
export type BuiltinProfile = (typeof BUILTIN_PROFILES)[number];
export type GovernorProfile = BuiltinProfile | 'custom';

const timeString = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式应为 HH:MM');
const timezoneString = z.string().min(1).refine((value) => {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value }).format(0);
    return true;
  } catch {
    return false;
  }
}, '无效的 IANA 时区');

const nonNegativeInt = z.number().int().min(0);
const nonNegativeMs = z.number().int().min(0).max(86_400_000 * 7);
const positiveInt = z.number().int().min(1);

export const governorLimitsSchema: z.ZodType<GovernorLimits> = z.object({
  global: z.object({
    perMinute: positiveInt.max(600),
    perHour: positiveInt.max(100_000),
    perDay: positiveInt.max(1_000_000),
    minGapMs: nonNegativeMs,
    jitterMs: nonNegativeMs,
  }),
  private: z.object({
    perHour: nonNegativeInt.max(100_000),
    perDay: nonNegativeInt.max(1_000_000),
    minIntervalMs: nonNegativeMs,
    replyMinIntervalMs: nonNegativeMs,
  }),
  group: z.object({
    perHour: nonNegativeInt.max(100_000),
    perDay: nonNegativeInt.max(1_000_000),
    minIntervalMs: nonNegativeMs,
    replyMinIntervalMs: nonNegativeMs,
    requireMention: z.boolean(),
  }),
  proactive: z.object({ perDay: nonNegativeInt.max(1_000_000) }),
  window: z.object({
    replyWindowMs: nonNegativeMs,
    replyTtlMs: nonNegativeMs,
    quietStart: timeString,
    quietEnd: timeString,
    timezone: timezoneString,
  }),
  warmup: z.object({
    days: z.number().int().min(0).max(60),
    curve: z.array(z.number().min(0.01).max(1)).min(1).max(30),
  }),
  content: z.object({ maxChars: positiveInt.max(10_000) }),
  retry: z.object({ maxAttempts: z.number().int().min(1).max(10), backoffMs: nonNegativeMs }),
  pause: z.object({
    baseMs: positiveInt.min(1000),
    factor: z.number().min(1).max(100),
    maxMs: positiveInt.min(1000),
    resetAfterMs: nonNegativeMs,
  }),
  pacing: z.object({
    typingBaseMs: nonNegativeMs,
    typingPerCharMs: nonNegativeMs,
    typingMinMs: nonNegativeMs,
    typingMaxMs: nonNegativeMs,
  }),
});

/**
 * 面向普通用户的自动保护设置：只暴露与安全习惯相关的开关/时长，
 * 不暴露配额与发送频率。未配置时使用内建默认值；保存时合并进完整限额。
 */
export const protectionSettingsSchema = z.object({
  quietHours: z.object({
    enabled: z.boolean(),
    start: timeString,
    end: timeString,
  }).strict(),
  requireMention: z.boolean(),
}).strict().superRefine((value, ctx) => {
  if (value.quietHours.enabled && value.quietHours.start === value.quietHours.end) {
    ctx.addIssue({ code: 'custom', path: ['quietHours'], message: '免打扰开始时间与结束时间不能相同' });
  }
});

export type ProtectionSettings = z.infer<typeof protectionSettingsSchema>;

const QUIET_DEFAULT_START = '23:00';
const QUIET_DEFAULT_END = '07:30';

/** 从完整限额投影出可编辑的保护设置；禁用时展示默认时段/时长，便于重新开启。 */
export function protectionSettingsFromLimits(limits: GovernorLimits): ProtectionSettings {
  const quietEnabled = limits.window.quietStart !== limits.window.quietEnd;
  return {
    quietHours: {
      enabled: quietEnabled,
      start: quietEnabled ? limits.window.quietStart : QUIET_DEFAULT_START,
      end: quietEnabled ? limits.window.quietEnd : QUIET_DEFAULT_END,
    },
    requireMention: limits.group.requireMention,
  };
}

/** 内建保护默认值（其余配额/节奏字段不对外展示，也不会被本函数改动）。 */
export function defaultProtectionSettings(timezone: string): ProtectionSettings {
  return protectionSettingsFromLimits(getProfileLimits('balanced', timezone));
}

/** 把保护设置合并进完整限额；关闭保护时用 0 窗口/同一免打扰起止表示不启用。 */
export function applyProtectionSettings(limits: GovernorLimits, settings: ProtectionSettings): GovernorLimits {
  const next: GovernorLimits = {
    ...limits,
    window: { ...limits.window },
    group: { ...limits.group },
  };
  if (settings.quietHours.enabled) {
    next.window.quietStart = settings.quietHours.start;
    next.window.quietEnd = settings.quietHours.end;
  } else {
    next.window.quietStart = '00:00';
    next.window.quietEnd = '00:00';
  }
  next.group.requireMention = settings.requireMention;
  return next;
}

export const governorSettingsSchema = z.union([
  z.object({ profile: z.enum(BUILTIN_PROFILES) }).strict(),
  z.object({ profile: z.literal('custom'), limits: governorLimitsSchema }).strict(),
]);

function baseLimits(): GovernorLimits {
  return {
    global: { perMinute: 5, perHour: 40, perDay: 120, minGapMs: 2500, jitterMs: 1500 },
    private: { perHour: 6, perDay: 20, minIntervalMs: 25_000, replyMinIntervalMs: 3000 },
    group: { perHour: 4, perDay: 15, minIntervalMs: 40_000, replyMinIntervalMs: 4000, requireMention: true },
    proactive: { perDay: 50 },
    window: { replyWindowMs: 120_000, replyTtlMs: 300_000, quietStart: '23:00', quietEnd: '07:30', timezone: 'Asia/Shanghai' },
    warmup: { days: 5, curve: [0.2, 0.4, 0.6, 0.8, 1.0] },
    content: { maxChars: 1800 },
    retry: { maxAttempts: 3, backoffMs: 5000 },
    pause: { baseMs: 3_600_000, factor: 4, maxMs: 86_400_000, resetAfterMs: 604_800_000 },
    pacing: { typingBaseMs: 800, typingPerCharMs: 45, typingMinMs: 1200, typingMaxMs: 5000 },
  };
}

const BALANCED_OVERRIDES: Partial<GovernorLimits> = {
  global: { perMinute: 10, perHour: 120, perDay: 300, minGapMs: 1000, jitterMs: 800 },
  private: { perHour: 12, perDay: 40, minIntervalMs: 12_000, replyMinIntervalMs: 2000 },
  group: { perHour: 8, perDay: 30, minIntervalMs: 20_000, replyMinIntervalMs: 3000, requireMention: true },
  proactive: { perDay: 150 },
};

/** 内置档案的完整限额副本（每次返回新对象，避免调用方修改常量）。 */
export function getProfileLimits(profile: BuiltinProfile, timezone: string): GovernorLimits {
  const limits = baseLimits();
  if (profile === 'balanced') {
    Object.assign(limits.global, BALANCED_OVERRIDES.global);
    Object.assign(limits.private, BALANCED_OVERRIDES.private);
    Object.assign(limits.group, BALANCED_OVERRIDES.group);
    Object.assign(limits.proactive, BALANCED_OVERRIDES.proactive);
  }
  limits.window.timezone = timezone;
  return limits;
}

/** 计算账号当前生效的限额：内置档案随时钟时区生成，custom 用库内完整覆盖。 */
export function effectiveLimits(
  account: { profile: GovernorProfile; limits: GovernorLimits | null },
  defaultTimezone: string,
): GovernorLimits {
  if (account.profile === 'custom' && account.limits) {
    const parsed = governorLimitsSchema.safeParse(account.limits);
    if (parsed.success) return parsed.data;
    // 库内数据损坏时退回稳健档案，保证调度器仍可工作
    return getProfileLimits('cautious', defaultTimezone);
  }
  return getProfileLimits(account.profile === 'balanced' ? 'balanced' : 'cautious', defaultTimezone);
}

export interface WarmupInfo {
  active: boolean;
  /** 1-based 养号天数；未启用养号时为 0 */
  day: number;
  days: number;
  factor: number;
}

/** 养号爬坡：按 warmupStartedAt 起经过的整天数在 curve 中取系数，超出天数后为 1。 */
export function warmupInfo(limits: GovernorLimits, warmupStartedAt: number | null, now: number): WarmupInfo {
  const { days, curve } = limits.warmup;
  if (warmupStartedAt === null || days <= 0 || curve.length === 0) {
    return { active: false, day: 0, days, factor: 1 };
  }
  const elapsed = now - warmupStartedAt;
  const dayIndex = Math.max(0, Math.floor(elapsed / 86_400_000));
  if (dayIndex >= days) return { active: false, day: days + 1, days, factor: 1 };
  const curveIndex = Math.min(curve.length - 1, Math.floor((dayIndex / days) * curve.length));
  return { active: true, day: dayIndex + 1, days, factor: curve[curveIndex] };
}

/** 养号系数应用到小时/日额度；正限额结果至少为 1，限额本身为 0 时仍为 0。 */
export function scaledLimit(limit: number, factor: number): number {
  if (limit <= 0) return 0;
  return Math.max(1, Math.floor(limit * factor));
}
