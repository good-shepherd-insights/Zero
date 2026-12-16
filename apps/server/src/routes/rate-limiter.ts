import { RateLimitWindow } from '../lib/rate-limit-store';
import { DurableObject } from 'cloudflare:workers';
import type { ZeroEnv } from '../env';

/** Counts hits for one rate-limit key; named `name:identifier`, so keys never share an object. */
export class RateLimiter extends DurableObject<ZeroEnv> {
  private window: RateLimitWindow;
  constructor(ctx: DurableObjectState, env: ZeroEnv) {
    super(ctx, env);
    this.window = new RateLimitWindow({
      exec: (sql, ...args) => ctx.storage.sql.exec(sql, ...args),
      transaction: (fn) => ctx.storage.transactionSync(fn),
    });
  }
  async limit(tokens: number, windowMs: number) {
    const { cleanupAt, ...result } = this.window.hit(tokens, windowMs, Date.now());
    await this.ctx.storage.setAlarm(cleanupAt);
    return result;
  }
  /** Once every hit has left the window, the object's storage is deleted. */
  async alarm() {
    const last = this.window.prune(Date.now());
    if (last === null) await this.ctx.storage.deleteAll();
    else await this.ctx.storage.setAlarm(last);
  }
}
