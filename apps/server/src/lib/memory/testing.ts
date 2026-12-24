import type { LabelStorage } from '../mail-label-store';
import { DatabaseSync } from 'node:sqlite';
import { FactQueue } from './fact-queue';

/** A FactQueue on an in-memory SQLite, and the storage under it, for tests. */
export const sqliteQueue = () => {
  const db = new DatabaseSync(':memory:');
  const storage: LabelStorage = {
    exec: (query, ...args) =>
      /^\s*SELECT/i.test(query)
        ? (db.prepare(query).all(...args) as Record<string, string | number | null>[])
        : (db.prepare(query).run(...args), []),
    transaction: (fn) => fn(),
  };
  return { queue: new FactQueue(storage), storage };
};
