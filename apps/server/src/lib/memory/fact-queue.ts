import type { LabelStorage } from '../mail-label-store';

/**
 * Threads waiting for fact extraction, in the mailbox's own SQLite. A thread is due when it was
 * marked after its last draw, whatever the new message's date, and a draw reads only messages it
 * has not read, so each message costs at most one model call however often its thread is used.
 */
export class FactQueue {
  constructor(private storage: LabelStorage) {
    storage.exec(`CREATE TABLE IF NOT EXISTS mail_memory_threads (
      thread_id TEXT PRIMARY KEY, newest INTEGER NOT NULL, extracted INTEGER NOT NULL DEFAULT 0
    )`);
    // The messages each thread's facts were drawn from; '' marks a thread drawn since this was kept.
    storage.exec(`CREATE TABLE IF NOT EXISTS mail_memory_read (
      thread_id TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (thread_id, key)
    )`);
  }

  mark(threads: { threadId: string; date: number }[]) {
    for (const { threadId, date } of threads)
      this.storage.exec(
        `INSERT INTO mail_memory_threads (thread_id, newest) VALUES (?, ?)
         ON CONFLICT (thread_id) DO UPDATE SET newest = max(newest + 1, excluded.newest)`,
        threadId,
        date,
      );
  }

  due(limit: number) {
    return [
      ...this.storage.exec(
        'SELECT thread_id, newest, extracted FROM mail_memory_threads WHERE newest > extracted LIMIT ?',
        limit,
      ),
    ].map((row) => ({
      threadId: String(row.thread_id),
      newest: Number(row.newest),
      extracted: Number(row.extracted),
    }));
  }

  /** The messages read from a thread so far; undefined if it was drawn before these were kept. */
  readKeys(threadId: string) {
    const keys = [
      ...this.storage.exec('SELECT key FROM mail_memory_read WHERE thread_id = ?', threadId),
    ].map((row) => String(row.key));
    return keys.length ? new Set(keys.filter(Boolean)) : undefined;
  }

  /** Marks a thread drawn up to `newest` (as due gave it), and the messages it read. */
  done(threadId: string, newest: number, read: string[]) {
    this.storage.transaction(() => {
      this.storage.exec(
        'UPDATE mail_memory_threads SET extracted = ? WHERE thread_id = ?',
        newest,
        threadId,
      );
      for (const key of ['', ...read])
        this.storage.exec(
          'INSERT OR IGNORE INTO mail_memory_read (thread_id, key) VALUES (?, ?)',
          threadId,
          key,
        );
    });
  }

  clear() {
    this.storage.exec('DELETE FROM mail_memory_threads');
    this.storage.exec('DELETE FROM mail_memory_read');
  }
}
