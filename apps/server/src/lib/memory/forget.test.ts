import { describe, expect, it, vi } from 'vitest';
import type { FactQueue } from './fact-queue';

const remove = vi.fn();
const forgetAll = vi.fn();
const opened: string[] = [];
vi.mock('./meaning', () => ({
  meaningIndex: (scope: { connectionId: string }) => (opened.push(scope.connectionId), { remove }),
}));
vi.mock('../ai/context', () => ({
  mailboxMemoryStore: (_db: unknown, scope: { connectionId: string }) => (
    opened.push(scope.connectionId), { forgetAll }
  ),
}));
const unshareFacts = vi.fn();
vi.mock('../ai/context/shared', () => ({
  orgShareStore: (_db: unknown, scope: { connectionId: string }) => (
    opened.push(scope.connectionId), { unshareFacts }
  ),
}));
vi.mock('../server-utils', () => ({ withDb: (run: (db: unknown) => unknown) => run('db') }));
const { forgetMemory } = await import('./forget');

describe('forgetMemory', () => {
  it("clears the mailbox's vectors, facts, fact shares and queue, and touches nothing else", async () => {
    const clear = vi.fn();
    const scope = { orgId: null, connectionId: 'box-a', userId: 'u', ourAi: true as const };
    await forgetMemory(scope, ['m1', 'm2'], { clear } as unknown as FactQueue);
    expect(remove).toHaveBeenCalledWith(['m1', 'm2']);
    expect(forgetAll).toHaveBeenCalledOnce();
    expect(unshareFacts).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledOnce();
    expect(opened).toEqual(['box-a', 'box-a', 'box-a']);
  });
});
