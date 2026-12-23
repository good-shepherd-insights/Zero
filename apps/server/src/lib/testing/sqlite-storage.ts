import type { LabelStorage } from '../mail-label-store';
import type { DatabaseSync } from 'node:sqlite';

/** A Durable Object's SQL storage, for tests: node:sqlite behind the LabelStorage interface. */
export function sqliteStorage(db: () => DatabaseSync): LabelStorage {
  return {
    exec(sql, ...args) {
      const statement = db().prepare(sql);
      return /^\s*(SELECT|PRAGMA)/i.test(sql)
        ? (statement.all(...args) as Record<string, string | number | null>[])
        : (statement.run(...args), []);
    },
    transaction(fn) {
      db().exec('BEGIN');
      try {
        fn();
        db().exec('COMMIT');
      } catch (error) {
        db().exec('ROLLBACK');
        throw error;
      }
    },
  };
}
