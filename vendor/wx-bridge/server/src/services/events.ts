export type BridgeEventType =
  | 'message'
  | 'account'
  | 'rule'
  | 'outbox'
  | 'risk'
  | 'webhook'
  | 'user'
  | 'command'
  | 'agent'
  | 'social';

export interface BridgeEvent {
  type: BridgeEventType;
  data: unknown;
  at: number;
}

export type EventListener = (event: BridgeEvent) => void;

/** 进程内事件总线：驱动管理端 SSE 与内部联动（例如风控事件 → Webhook）。 */
export class EventBus {
  private readonly listeners = new Set<EventListener>();

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(type: BridgeEventType, data: unknown): void {
    const event: BridgeEvent = { type, data, at: Date.now() };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // 监听者异常不能影响业务主流程
      }
    }
  }
}
