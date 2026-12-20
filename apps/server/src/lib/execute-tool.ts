import { asSchema, type FlexibleSchema, type ToolExecutionOptions, type ToolSet } from 'ai';
import chatConfig from './chat.json';
import { Tools } from '../types';
import { z } from 'zod';

/** The tools that run without the user's approval, for callers with no one to ask (voice). */
export const unattendedTools = <T extends ToolSet>(toolset: T) =>
  Object.fromEntries(Object.entries(toolset).filter(([, t]) => !t.needsApproval)) as Partial<T>;

const chatToolNames = new Set<string>(
  z.object({ tools: z.array(z.enum(Tools)) }).parse(chatConfig).tools,
);

/** The tools the assistant chat offers (lib/chat.json): one that needs approval only once its card exists. */
export const chatTools = <T extends ToolSet>(toolset: T) =>
  Object.fromEntries(
    Object.entries(toolset).filter(([name]) => chatToolNames.has(name)),
  ) as Partial<T>;

/** Checks untrusted input against a tool's schema; throws the schema's error when it fails. */
export const validateToolInput = async <INPUT>(
  mailTool: { inputSchema: FlexibleSchema<INPUT> },
  input: unknown,
) => {
  const { validate } = asSchema(mailTool.inputSchema);
  if (!validate) throw new Error('Tool has no input validator');
  const result = await validate(input);
  if (!result.success) throw result.error;
  return result.value;
};

/**
 * A tool picked by name at run time. `execute` is a method so any tool fits: its input is
 * checked against that same tool's schema before the call.
 */
type NamedTool = {
  inputSchema: FlexibleSchema<unknown>;
  execute?(input: unknown, options: ToolExecutionOptions<Record<string, unknown>>): unknown;
};

const isStream = (value: unknown): value is AsyncIterable<unknown> =>
  typeof value === 'object' && value !== null && Symbol.asyncIterator in value;

/** Runs a tool outside a model turn (voice, assistant webhooks): validated input, no model context. */
export const executeTool = async (mailTool: NamedTool, input: unknown): Promise<unknown> => {
  if (!mailTool.execute) throw new Error('Tool cannot execute');
  const output = await mailTool.execute(await validateToolInput(mailTool, input), {
    toolCallId: crypto.randomUUID(),
    messages: [],
    context: {},
  });
  if (isStream(output)) throw new Error('Streaming tools cannot run outside a model turn');
  return output;
};
