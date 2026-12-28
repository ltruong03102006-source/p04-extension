interface QueuedTask {
  readonly sourceId: string;
  readonly run: () => Promise<void>;
  readonly cancel: () => void;
}

export interface ConcurrencyConfig {
  readonly globalConcurrency: number;
  readonly perSourceConcurrency: number;
}

export class ConcurrencyManager {
  private readonly queues = new Map<string, QueuedTask[]>();
  private readonly sourceOrder: string[] = [];
  private readonly activeBySource = new Map<string, number>();
  private activeTotal = 0;
  private roundRobinIndex = 0;

  constructor(private readonly config: ConcurrencyConfig) {}

  getActiveCount(): number {
    return this.activeTotal;
  }

  getQueuedCount(): number {
    let count = 0;
    for (const queue of this.queues.values()) {
      count += queue.length;
    }
    return count;
  }

  schedule<T>(sourceId: string, task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const queued: QueuedTask = {
        sourceId,
        run: async () => {
          try {
            const result = await task();
            resolve(result);
          } catch (error) {
            reject(error);
          }
        },
        cancel: () => {
          reject(
            new DOMException(
              `Queued task for source "${sourceId}" was cancelled.`,
              'AbortError',
            ),
          );
        },
      };

      let queue = this.queues.get(sourceId);
      if (!queue) {
        queue = [];
        this.queues.set(sourceId, queue);
        this.sourceOrder.push(sourceId);
      }
      queue.push(queued);
      this.drain();
    });
  }

  cancelPending(predicate?: (sourceId: string) => boolean): number {
    let cancelled = 0;
    for (const [sourceId, queue] of this.queues.entries()) {
      if (!predicate || predicate(sourceId)) {
        while (queue.length > 0) {
          const item = queue.shift();
          if (item) {
            cancelled += 1;
            item.cancel();
          }
        }
      }
    }
    return cancelled;
  }

  private pickNextTask(): QueuedTask | null {
    if (this.sourceOrder.length === 0) {
      return null;
    }

    for (let offset = 0; offset < this.sourceOrder.length; offset += 1) {
      const index = (this.roundRobinIndex + offset) % this.sourceOrder.length;
      const sourceId = this.sourceOrder[index];
      if (!sourceId) {
        continue;
      }
      const queue = this.queues.get(sourceId);
      if (!queue || queue.length === 0) {
        continue;
      }
      const activeForSource = this.activeBySource.get(sourceId) ?? 0;
      if (activeForSource >= this.config.perSourceConcurrency) {
        continue;
      }
      const task = queue.shift();
      if (task) {
        this.roundRobinIndex = (index + 1) % this.sourceOrder.length;
        return task;
      }
    }
    return null;
  }

  private drain(): void {
    while (this.activeTotal < this.config.globalConcurrency) {
      const task = this.pickNextTask();
      if (!task) {
        break;
      }
      this.activeTotal += 1;
      const activeForSource = this.activeBySource.get(task.sourceId) ?? 0;
      this.activeBySource.set(task.sourceId, activeForSource + 1);

      void task.run().finally(() => {
        this.activeTotal -= 1;
        const current = this.activeBySource.get(task.sourceId) ?? 1;
        if (current <= 1) {
          this.activeBySource.delete(task.sourceId);
        } else {
          this.activeBySource.set(task.sourceId, current - 1);
        }
        this.drain();
      });
    }
  }
}
