import { badRequest } from '../domain/errors.js';
import type { AdapterType } from '../domain/types.js';
import type { MessagingAdapter } from './types.js';

/** 适配器注册表：按账号的 adapter 类型分发 start/stop/send，并汇总连接状态。 */
export class AdapterRegistry {
  private readonly adapters = new Map<string, MessagingAdapter>();

  register(adapter: MessagingAdapter): void {
    this.adapters.set(adapter.type, adapter);
  }

  get(type: AdapterType | string): MessagingAdapter {
    const adapter = this.adapters.get(type);
    if (!adapter) throw badRequest('unknown_adapter', `不支持的适配器类型: ${type}`);
    return adapter;
  }

  /** 停止某账号在所有适配器上的连接（不存在的适配器自动忽略）。 */
  stop(accountId: string): void {
    for (const adapter of this.adapters.values()) {
      try {
        const result = adapter.stop(accountId);
        if (result instanceof Promise) void result.catch(() => undefined);
      } catch {
        // 停止失败不阻断账号禁用流程
      }
    }
  }

  /** 停止某账号并等待所有适配器（含 Native Worker 子进程）真正退出。 */
  async stopAccount(accountId: string): Promise<void> {
    for (const adapter of this.adapters.values()) {
      try {
        await adapter.stop(accountId);
      } catch {
        // 停止失败不阻断账号禁用/删除流程
      }
    }
  }

  isConnected(accountId: string): boolean {
    for (const adapter of this.adapters.values()) {
      if (adapter.isConnected(accountId)) return true;
    }
    return false;
  }

  /** 立即唤醒某账号的适配器重连（例如本机 Native API 刚启动完成）。 */
  reconnect(accountId: string): void {
    for (const adapter of this.adapters.values()) {
      try {
        adapter.reconnect?.(accountId);
      } catch {
        // 重连唤醒失败不阻断登录流程
      }
    }
  }

  async stopAll(): Promise<void> {
    for (const adapter of this.adapters.values()) {
      await adapter.stopAll();
    }
  }
}
