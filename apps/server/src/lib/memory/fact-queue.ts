import type { LabelStorage } from '../mail-label-store';

/**
 * Threads waiting for fact extraction, in the mailbox's own SQLite. A thread is due when its
 * newest message is newer than the one facts were last drawn from, so each version of a thread
 * costs at most one model call however often it is used.
 */
export class FactQueue {
  constructor(private storage: LabelStorage) {
    storage.exec(`CREATE TABLE IF NOT EXISTS mail_memory_threads (
      thread_id TEXT PRIMARY KEY, newest INTEGER NOT NULL, extracted INTEGER NOT NULL DEFAULT 0
    )`);
  }

  mark(threads: { threadId: string; date: number }[]) {
    for (const { threadId, date } of threads)
      this.storage.exec(
        `INSERT INTO mail_memory_threads (thread_id, newest) VALUES (?, ?)
         ON CONFLICT (thread_id) DO UPDATE SET newest = max(newest, excluded.newest)`,
        threadId,
        date,
      );
  }

  due(limit: number) {
    return [
      ...this.storage.exec(
        'SELECT thread_id, newest FROM mail_memory_threads WHERE newest > extracted LIMIT ?',
        limit,
      ),
    ].map((row) => ({ threadId: String(row.thread_id), newest: Number(row.newest) }));
  }

  done(threadId: string, newest: number) {
    this.storage.exec(
      'UPDATE mail_memory_threads SET extracted = ? WHERE thread_id = ?',
      newest,
      threadId,
    );
  }

  clear() {
    this.storage.exec('DELETE FROM mail_memory_threads');
  }
}
