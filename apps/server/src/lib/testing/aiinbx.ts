import { AiInbxMailManager } from '../driver/aiinbx';
import type { MailTransport } from '../driver/types';
import { sqliteStorage } from './sqlite-storage';
import { DatabaseSync } from 'node:sqlite';

/** A fetch that records requests and answers from `reply`. */
export const fakeFetch = (reply: (url: string, init?: RequestInit) => Response) => {
  const calls: { url: string; init?: RequestInit; body?: Record<string, unknown> }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return reply(url, init);
  }) as typeof fetch;
  return { fetcher, calls };
};

export const json = (body: unknown, status = 201) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** The AI Inbx mailbox me@cold.test, on a plan of 10 emails a day of which `sentToday` are gone. */
export const aiInbxMailbox = ({
  transport,
  sentToday = 0,
}: {
  transport: MailTransport;
  sentToday?: number;
}) => {
  const db = new DatabaseSync(':memory:');
  const blobs = new Map<string, Uint8Array>();
  return new AiInbxMailManager(
    {
      auth: { userId: 'u', accessToken: '', refreshToken: '', email: 'me@cold.test' },
      storage: sqliteStorage(() => db),
      settings: {
        connectionId: 'c1',
        address: 'me@cold.test',
        displayName: 'Me',
        readStatus: async () => 'active',
        sendPool: {
          reserve: async () => null,
          release: async () => {},
          usage: async () => ({
            plan: { id: 'free', price: { amount: 0, currency: 'USD' } },
            sentToday,
            dailyLimit: 10,
            sentThisMonth: 0,
            monthlyLimit: 100,
          }),
        },
        pauseRule: () => undefined,
        searchBackfill: { batch: 25, intervalMs: 0, attempts: 3 },
        apiKey: 'key',
        spaceKey: 'org_1',
        limits: { queueSample: 2000, pageSize: 100, maxItems: 1000, heldDays: 31 },
      },
    },
    {
      blobs: {
        get: async (key) => blobs.get(key) ?? null,
        put: async (key, value) => void blobs.set(key, value),
        delete: async (key) => void blobs.delete(key),
      },
      transport,
    },
  );
};
