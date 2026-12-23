import { describe, expect, it } from 'vitest';
import { chatTools } from './execute-tool';
import { Tools } from '../types';
import { tool } from 'ai';
import { z } from 'zod';

describe('chatTools', () => {
  it('offers only the tools in lib/chat.json: no approval tool whose card is not built', () => {
    const all = Object.fromEntries(
      Object.values(Tools).map((name) => [name, tool({ inputSchema: z.object({}) })]),
    );
    const offered = Object.keys(chatTools(all));
    expect(offered).toEqual(expect.arrayContaining([Tools.SendEmail, Tools.BulkArchive]));
    for (const held of [Tools.ModifyLabels, Tools.DeleteLabel, Tools.BulkDelete])
      expect(offered).not.toContain(held);
  });
});
