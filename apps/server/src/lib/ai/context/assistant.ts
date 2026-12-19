import { isTextUIPart, type UIMessage } from 'ai';
import { withDb } from '../../server-utils';
import { AiChatPrompt } from '../../prompts';
import type { AiScope } from '../scope';
import { contextFor } from '.';

/** The assistant's system prompt for a chat turn: its rules, then its layers searched with the user's last message. */
export const assistantSystem = async (
  scope: AiScope,
  messages: UIMessage[],
  chat: { threadId?: string | null },
) => {
  const query = (messages.findLast((m) => m.role === 'user')?.parts ?? [])
    .filter(isTextUIPart)
    .map((part) => part.text)
    .join('\n');
  const threadId = chat.threadId ?? undefined;
  const known = await withDb((db) => contextFor(db, scope, 'assistant', { query, threadId }));
  return [AiChatPrompt(chat), known].filter(Boolean).join('\n\n');
};
