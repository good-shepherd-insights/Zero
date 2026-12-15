import { ConnectDomainSetup, ManualDomainSetup, domainSetup } from './domains';
import { afterEach, describe, expect, it, vi } from 'vitest';

const env = {
  CONNECT_URL: 'https://connect.test',
  CONNECT_API_KEY: 'ck_test',
  VITE_PUBLIC_APP_URL: 'https://app.test',
};

/** One-table fake of the queries the domain setup providers make. */
const fakeDb = () => {
  let row: { domain: string; userId: string; state: string; details: unknown } | undefined;
  return {
    row: () => row,
    db: {
      query: { cloudflareMailDomain: { findFirst: async () => row } },
      insert: () => ({
        values: (v: { domain: string; userId: string; state: string }) => ({
          onConflictDoNothing: async () => void (row ??= { ...v, details: null }),
        }),
      }),
      update: () => ({ set: (v: object) => ({ where: async () => void Object.assign(row!, v) }) }),
    } as never,
  };
};

afterEach(() => vi.unstubAllGlobals());

describe('domainSetup', () => {
  it('uses connect only when it is configured', () => {
    expect(domainSetup(fakeDb().db, env)).toBeInstanceOf(ConnectDomainSetup);
    expect(domainSetup(fakeDb().db, {})).toBeInstanceOf(ManualDomainSetup);
    expect(domainSetup(fakeDb().db, {})).not.toBeInstanceOf(ConnectDomainSetup);
  });
});

describe('ConnectDomainSetup', () => {
  it('starts one connect session per domain and returns its page', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ id: 's1', url: 'https://connect.test/s/s1' }, { status: 201 }),
    );
    vi.stubGlobal('fetch', fetch);
    const { db, row } = fakeDb();
    const setup = new ConnectDomainSetup(db, env, []);

    const first = await setup.start('Acme.test', 'u1');
    expect(first).toMatchObject({
      domain: 'acme.test',
      state: 'pending',
      records: [],
      setupUrl: 'https://connect.test/s/s1',
    });
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({
      domain: 'acme.test',
      returnUrl: 'https://app.test/mail',
      reference: 'acme.test',
    });
    expect(row()?.details).toEqual({
      connectSessionId: 's1',
      setupUrl: 'https://connect.test/s/s1',
    });

    // Coming back (or asking again) reuses the session.
    expect((await setup.start('acme.test', 'u1')).setupUrl).toBe('https://connect.test/s/s1');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('starts nothing for a domain another account owns', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { db } = fakeDb();
    await new ManualDomainSetup(db, {}, []).start('acme.test', 'owner');
    const status = await new ConnectDomainSetup(db, env, []).start('acme.test', 'someone-else');
    expect(status.ownerId).toBe('owner');
    expect(fetch).not.toHaveBeenCalled();
  });
});
