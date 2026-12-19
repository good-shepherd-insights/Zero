import type { UIMessage } from 'ai';
import { z } from 'zod';

/**
 * Chats saved before the ai 7 upgrade are in the ai 4 message shape
 * (`content` string, `tool-invocation` / `mimeType` parts). The chat library
 * passes them through unconverted, so they are converted here, on read.
 */

const v4Message = z.object({
  id: z.string(),
  role: z.enum(['system', 'user', 'assistant', 'data']),
  content: z.string(),
  experimental_attachments: z
    .array(
      z.object({
        name: z.string().optional(),
        contentType: z.string().optional(),
        url: z.string(),
      }),
    )
    .optional(),
  parts: z.array(z.unknown()).optional(),
});

const v4Part = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('reasoning'), reasoning: z.string() }),
  z.object({ type: z.literal('step-start') }),
  z.object({ type: z.literal('file'), mimeType: z.string(), data: z.string() }),
  z.object({
    type: z.literal('source'),
    source: z.object({ id: z.string(), url: z.string(), title: z.string().optional() }),
  }),
  z.object({
    type: z.literal('tool-invocation'),
    toolInvocation: z.object({
      toolCallId: z.string(),
      toolName: z.string(),
      args: z.unknown(),
      state: z.enum(['partial-call', 'call', 'result']),
      result: z.unknown().optional(),
    }),
  }),
]);

export const isV4Message = (message: unknown) => v4Message.safeParse(message).success;

type Part = UIMessage['parts'][number];

const fromV4Part = (raw: unknown): Part | null => {
  const parsed = v4Part.safeParse(raw);
  if (!parsed.success) return null;
  const part = parsed.data;
  switch (part.type) {
    case 'text':
    case 'step-start':
      return part;
    case 'reasoning':
      return { type: 'reasoning', text: part.reasoning };
    case 'file':
      return {
        type: 'file',
        mediaType: part.mimeType,
        url: `data:${part.mimeType};base64,${part.data}`,
      };
    case 'source':
      return {
        type: 'source-url',
        sourceId: part.source.id,
        url: part.source.url,
        title: part.source.title,
      };
    case 'tool-invocation': {
      const { toolCallId, toolName, args, state, result } = part.toolInvocation;
      return state === 'result'
        ? {
            type: 'dynamic-tool',
            toolCallId,
            toolName,
            state: 'output-available',
            input: args,
            output: result,
          }
        : // A call saved without its result never finished; it is settled so the transcript stays valid.
          {
            type: 'dynamic-tool',
            toolCallId,
            toolName,
            state: 'output-error',
            input: args,
            errorText: 'Interrupted',
          };
    }
  }
};

/** Converts one stored message; null for anything that is not an ai 4 user, assistant or system message. */
export const fromV4Message = (raw: unknown): UIMessage | null => {
  const parsed = v4Message.safeParse(raw);
  if (!parsed.success || parsed.data.role === 'data') return null;
  const { id, role, content, experimental_attachments = [], parts } = parsed.data;
  const files: Part[] = experimental_attachments.map((file) => ({
    type: 'file',
    mediaType: file.contentType ?? 'application/octet-stream',
    filename: file.name,
    url: file.url,
  }));
  const converted = (parts ?? []).map(fromV4Part).filter((part) => part !== null);
  // Messages saved before parts existed, or with none kept, still have their text in `content`.
  const body: Part[] = converted.length || !content ? converted : [{ type: 'text', text: content }];
  return { id, role, parts: [...files, ...body] };
};
