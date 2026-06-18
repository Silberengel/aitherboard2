/**
 * Serializes filter queries app-wide: one filter at a time, fan-out to all relays
 * in parallel inside each query. No relay receives multiple filters concurrently.
 */
class RelayQueryQueue {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active === 0) {
      this.active = 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.waiters.push(() => {
        this.active = 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.active = 0;
    const next = this.waiters.shift();
    if (next) next();
  }
}

export const relayQueryQueue = new RelayQueryQueue();
