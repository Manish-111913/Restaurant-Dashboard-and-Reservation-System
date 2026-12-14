import { AUTOMATION_KEYS } from '@rr/shared';
import type { AppDeps } from '../../types.js';
import { runFlow } from './flows.js';

/**
 * In-process scheduler: every tick runs each enabled flow once, sequentially.
 * Safe to run in several API instances: flows take an advisory lock and every action
 * is de-duplicated in the database, so nothing is ever sent twice.
 */
export class AutomationScheduler {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;
  private stopped = true;

  constructor(
    private readonly deps: AppDeps,
    private readonly tickMs: number,
  ) {}

  async tick(): Promise<void> {
    for (const key of AUTOMATION_KEYS) {
      if (this.stopped) return;
      await runFlow(this.deps, key, 'SCHEDULE').catch((err) => this.deps.logger.error({ err, flow: key }, 'Automation tick failed'));
    }
  }

  start(): void {
    this.stopped = false;
    const loop = async () => {
      if (this.stopped) return;
      this.running = this.tick();
      await this.running;
      if (!this.stopped) this.timer = setTimeout(loop, this.tickMs);
    };
    // First tick shortly after start-up, then on the interval.
    this.timer = setTimeout(loop, Math.min(5000, this.tickMs));
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }
}
