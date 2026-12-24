import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCoalescedRunner } from './mail-cache-sync';

describe('createCoalescedRunner', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs the first trigger immediately', async () => {
    const run = vi.fn();
    createCoalescedRunner(run, 2000).trigger();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('coalesces a burst into one trailing run and never drops the last update', async () => {
    const run = vi.fn();
    const r = createCoalescedRunner(run, 2000);
    for (let i = 0; i < 10; i++) {
      r.trigger();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(run).toHaveBeenCalledTimes(1); // leading
    await vi.advanceTimersByTimeAsync(2000);
    expect(run).toHaveBeenCalledTimes(2); // trailing covers the burst
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(2); // nothing pending, timer stops
  });

  it('caps a sustained stream at one run per window', async () => {
    const run = vi.fn();
    const r = createCoalescedRunner(run, 2000);
    for (let i = 0; i < 100; i++) {
      r.trigger();
      await vi.advanceTimersByTimeAsync(100); // 10s of 10 msgs/s
    }
    await vi.advanceTimersByTimeAsync(2000);
    expect(run.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(run.mock.calls.length).toBeLessThanOrEqual(7);
  });

  it('runs immediately again after a quiet window', async () => {
    const run = vi.fn();
    const r = createCoalescedRunner(run, 2000);
    r.trigger();
    await vi.advanceTimersByTimeAsync(2500);
    r.trigger();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('cancel drops a pending trailing run', async () => {
    const run = vi.fn();
    const r = createCoalescedRunner(run, 2000);
    r.trigger();
    r.trigger();
    r.cancel();
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
