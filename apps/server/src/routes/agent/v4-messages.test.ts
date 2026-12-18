import { fromV4Message, isV4Message } from './v4-messages';
import fixture from './fixtures/v4-chat.json';
import { describe, expect, it } from 'vitest';
import { validateUIMessages } from 'ai';

describe('v4 chat messages', () => {
  it('converts a chat saved by ai 4 into valid UI messages', async () => {
    expect(fixture.every(isV4Message)).toBe(true);
    const messages = fixture.map(fromV4Message);
    expect(messages).toEqual([
      {
        id: 'user-1',
        role: 'user',
        parts: [
          {
            type: 'file',
            mediaType: 'text/plain',
            filename: 'note.txt',
            url: 'data:text/plain;base64,aGVsbG8=',
          },
          { type: 'text', text: 'Find my latest invoice' },
        ],
      },
      {
        id: 'assistant-1',
        role: 'assistant',
        parts: [
          { type: 'step-start' },
          { type: 'reasoning', text: 'The user wants the latest invoice, so search first.' },
          {
            type: 'dynamic-tool',
            toolCallId: 'call_1',
            toolName: 'inboxRag',
            state: 'output-available',
            input: { query: 'invoice' },
            output: ['thread-1'],
          },
          { type: 'step-start' },
          { type: 'file', mediaType: 'text/plain', url: 'data:text/plain;base64,aGVsbG8=' },
          { type: 'text', text: 'Your latest invoice is from [Sender], dated [Date].' },
        ],
      },
    ]);
    await expect(
      validateUIMessages({ messages: messages.filter((m) => m !== null) }),
    ).resolves.toHaveLength(2);
  });

  it('leaves current messages alone', () => {
    const current = { id: 'm', role: 'user', parts: [{ type: 'text', text: 'hi' }] };
    expect(isV4Message(current)).toBe(false);
    expect(fromV4Message(current)).toBeNull();
  });

  it('falls back to content when a message has no usable parts', () => {
    for (const parts of [undefined, [], [{ type: 'unknown-part' }]]) {
      expect(fromV4Message({ id: 'u', role: 'user', content: 'Hello', parts })?.parts).toEqual([
        { type: 'text', text: 'Hello' },
      ]);
    }
  });

  it('settles a tool call saved without its result', () => {
    const message = fromV4Message({
      id: 'a',
      role: 'assistant',
      content: '',
      parts: [
        {
          type: 'tool-invocation',
          toolInvocation: { state: 'call', toolCallId: 'c', toolName: 'inboxRag', args: {} },
        },
      ],
    });
    expect(message?.parts).toEqual([
      {
        type: 'dynamic-tool',
        toolCallId: 'c',
        toolName: 'inboxRag',
        state: 'output-error',
        input: {},
        errorText: 'Interrupted',
      },
    ]);
  });
});
