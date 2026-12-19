import { isTextUIPart, type UIMessage } from 'ai';
import { withDb } from '../../server-utils';
import type { AiScope } from '../scope';
import { contextFor } from '.';

/** The assistant's context for a chat turn: its layers, searched with the user's last message. */
export const assistantContext = (scope: AiScope, messages: UIMessage[], threadId?: string) => {
  const query = (messages.findLast((m) => m.role === 'user')?.parts ?? [])
    .filter(isTextUIPart)
    .map((part) => part.text)
    .join('\n');
  return withDb((db) => contextFor(db, scope, 'assistant', { query, threadId }));
};
