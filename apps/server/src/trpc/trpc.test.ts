import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../env', () => ({ env: {} }));
vi.mock('../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../lib/server-utils', () => ({ getActiveConnection: vi.fn(), getZeroDB: vi.fn() }));

const { assertConnectionAllowed } = await import('./trpc');

const check = vi.fn();
const ctx = (autumn?: { check: typeof check }) =>
  ({ c: { var: { autumn }, req: { header: () => undefined } }, sessionUser: { id: 'user-1' } }) as never;

describe('assertConnectionAllowed', () => {
  beforeEach(() => vi.clearAllMocks());

  it('allows a mailbox the plan has room for', async () => {
    check.mockResolvedValue({ data: { allowed: true }, error: null });
    await expect(assertConnectionAllowed(ctx({ check }))).resolves.toBeUndefined();
    expect(check).toHaveBeenCalledWith({ customer_id: 'user-1', feature_id: 'connections' });
  });

  it('refuses one past the plan', async () => {
    check.mockResolvedValue({ data: { allowed: false }, error: null });
    await expect(assertConnectionAllowed(ctx({ check }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('refuses when billing is not configured, answers an error, or throws', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(assertConnectionAllowed(ctx())).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    check.mockResolvedValueOnce({ data: null, error: new Error('down') });
    await expect(assertConnectionAllowed(ctx({ check }))).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    check.mockRejectedValueOnce(new Error('network'));
    await expect(assertConnectionAllowed(ctx({ check }))).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });
});
