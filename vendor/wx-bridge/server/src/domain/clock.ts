/** 可注入时钟：生产环境用系统时间，测试用 FakeClock 推进。 */
export interface Clock {
  now(): number;
}

export const systemClock: Clock = {
  now: () => Date.now(),
};

export class FakeClock implements Clock {
  private current: number;

  constructor(start: number | string = '2026-12-24T10:00:00+08:00') {
    this.current = typeof start === 'string' ? Date.parse(start) : start;
  }

  now(): number {
    return this.current;
  }

  advance(ms: number): number {
    this.current += ms;
    return this.current;
  }

  set(value: number | string): void {
    this.current = typeof value === 'string' ? Date.parse(value) : value;
  }
}
