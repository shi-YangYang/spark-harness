import type { AppConfig } from '../config.js';
import type { Clock } from '../domain/clock.js';
import type { LoggerLike } from '../domain/logger.js';
import { AdapterSendError, type OutboxItem } from '../domain/types.js';
import type { AdapterRegistry } from '../adapters/registry.js';
import type { AccountService } from '../services/accounts.js';
import type { EventBus } from '../services/events.js';
import type { MessageService } from '../services/messages.js';
import type { OutboxService } from '../services/outbox.js';
import { evaluateSend } from './policy.js';
import { effectiveLimits } from './profiles.js';

export interface SchedulerHooks {
  autoResumeDue(): void | Promise<void>;
}

/**
 * 发送调度器：唯一调用 Adapter.send 的组件。
 * 每次 tick：先恢复历史遗留的风控暂停，再按优先级取出到期 pending 任务，
 * 交给纯策略 evaluateSend 判定发送/延迟/过期/拦截。任务逐条 await 串行发送，
 * 任意时刻最多只有一个发送在途；不再施加额度窗口、风控暂停或发送间隔冷却。
 */
export class SendScheduler {
  private timer?: NodeJS.Timeout;
  private running = false;
  private disposed = false;
  private hooks: SchedulerHooks | null = null;

  constructor(
    private readonly outbox: OutboxService,
    private readonly accounts: AccountService,
    private readonly messages: MessageService,
    private readonly adapters: AdapterRegistry,
    private readonly events: EventBus,
    private readonly clock: Clock,
    private readonly config: AppConfig,
    private readonly rng: () => number,
    private readonly logger: LoggerLike,
  ) {}

  setHooks(hooks: SchedulerHooks): void {
    this.hooks = hooks;
  }

  /** 供 /readyz 判断调度循环是否已启动且未在关闭中。 */
  get started(): boolean {
    return Boolean(this.timer) && !this.disposed;
  }

  start(): void {
    if (this.timer) return;
    this.disposed = false;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.config.tickMs);
    this.timer.unref?.();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.disposed = true;
  }

  private emitOutbox(id: string): void {
    try {
      this.events.emit('outbox', { item: this.outbox.get(id) });
    } catch {
      // 记录可能已被清理，忽略事件
    }
  }

  /** 单次调度；测试可直接调用。并发调用会被忽略，保证最多一个发送在途。 */
  async tick(): Promise<void> {
    if (this.running || this.disposed) return;
    this.running = true;
    try {
      await this.hooks?.autoResumeDue();
      const now = this.clock.now();
      const jobs = this.outbox.duePending(now, 25);
      for (const job of jobs) {
        if (this.disposed) break;
        const stopBatch = await this.process(job);
        // 成功发送后继续逐条处理下一任务；传输类失败后结束本轮，等待退避窗口。
        if (stopBatch) break;
      }
    } catch (error) {
      this.logger.error({ err: error }, 'scheduler tick failed');
    } finally {
      this.running = false;
    }
  }

  private async process(job: OutboxItem): Promise<boolean> {
    const now = this.clock.now();
    const account = this.accounts.find(job.accountId);
    if (!account) {
      this.outbox.markDeferred(job.id, 'block', 'account_missing', now, now);
      this.emitOutbox(job.id);
      return false;
    }
    const limits = effectiveLimits(account, this.config.timezone);
    const conversationType = this.messages.conversationType(account.id, job.conversationId);
    const outcome = evaluateSend(
      { createdAt: job.createdAt, conversationId: job.conversationId, conversationType },
      {
        limits,
        now,
        accountEnabled: account.enabled,
        accountStatus: account.status,
        latestInboundAt: this.messages.latestInboundAt(account.id, job.conversationId),
      },
    );

    if (outcome.action === 'cancel') {
      // 账号被停用：待发任务作废为 cancelled（不是守卫拦截的 blocked）
      this.outbox.markCancelled(job.id, outcome.reason, now);
      this.emitOutbox(job.id);
      return false;
    }
    if (outcome.action === 'defer') {
      this.outbox.markDeferred(job.id, 'defer', outcome.reason, outcome.until!, now);
      this.emitOutbox(job.id);
      return false;
    }
    if (outcome.action === 'expire' || outcome.action === 'block') {
      this.outbox.markDeferred(job.id, outcome.action, outcome.reason, now, now);
      this.emitOutbox(job.id);
      return false;
    }

    const sendNow = this.clock.now();
    if (!this.outbox.markSending(job.id, sendNow)) return false;
    this.emitOutbox(job.id);

    const adapter = this.adapters.get(account.adapter);
    const attemptNo = job.attempts + 1;
    try {
      await adapter.send(account, job.conversationId, job.content, { kind: job.kind, mediaPath: job.mediaPath, requestId: job.id, meta: job.meta });
      const sentAt = this.clock.now();
      const sentMessage = this.outbox.transaction(() => {
        const message = this.messages.recordOutbound(account, {
          conversationId: job.conversationId,
          conversationType,
          conversationName: this.messages.getContact(account.id, job.conversationId)?.name ?? null,
          content: job.content,
          kind: job.kind,
          mediaPath: job.mediaPath,
          timestamp: sentAt,
          // 由 Agent 运行（最终回答或工具主动外发）产生的消息在本地 SQLite 单独标记 role=agent。
          role: job.meta?.agent && typeof job.meta.agent === 'object' ? 'agent' : 'user',
          // 事务提交前不能广播：回滚会留下与数据库不一致的幽灵消息事件。
          emitEvent: false,
        });
        this.outbox.markSent(job.id, sentAt, message.id, outcome.isReply);
        return message;
      });
      this.events.emit('message', { message: sentMessage, action: 'created' });
      this.emitOutbox(job.id);
      return false;
    } catch (error) {
      const failAt = this.clock.now();
      const code = error instanceof AdapterSendError ? error.code : 'transient';
      const message = error instanceof Error ? error.message : String(error);
      if (!(error instanceof AdapterSendError)) {
        this.logger.error({ err: error, outboxId: job.id }, 'adapter send threw an unexpected error');
      }
      if (code === 'risk' || code === 'transient' || code === 'offline') {
        // risk 信号只记录审计，不再暂停账号或施加冷却；发送任务按普通传输失败退避重试。
        if (code === 'risk') {
          this.accounts.reportRisk(account.id, { type: 'rate_limited', message, source: 'send_error' });
        }
        if (attemptNo >= limits.retry.maxAttempts) {
          this.outbox.markFailed(job.id, failAt, message);
        } else {
          // 仅对当前失败任务做指数退避 + 正向随机抖动（最高 +50%）；不阻塞账号与其他任务。
          const baseDelay = limits.retry.backoffMs * Math.pow(2, attemptNo - 1);
          const delay = baseDelay + Math.round(this.rng() * baseDelay * 0.5);
          const until = failAt + delay;
          this.outbox.markRetry(job.id, failAt, message, until, code === 'offline' ? 'offline' : 'transient');
        }
        this.emitOutbox(job.id);
        return true;
      }
      // invalid / unsupported 不重试；该任务失败不影响同批其他正常任务继续调度
      this.outbox.markFailed(job.id, failAt, message);
      this.emitOutbox(job.id);
      return false;
    }
  }
}
