import { emailContentQueryOptions, shouldLoadEmailImages } from '@/lib/email-content-query';
import { buildPrintDocument, printDocument } from '@/lib/print-email';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';
import { formatDateTime } from '@/lib/timezones';
import { useLabels } from '@/hooks/use-labels';
import { cleanHtml } from '@/lib/email-utils';
import type { ParsedMessage } from '@/types';
import { useCallback } from 'react';

/**
 * Prints one email or a thread. Bodies are the reading pane's processed HTML (same remote-image
 * rule as on screen, light theme for paper), cleaned again here; labels are the person's own.
 */
export function usePrintMessages() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: settings } = useSettings();
  const { userLabels } = useLabels();
  const { mutateAsync: process } = useMutation(trpc.mail.processEmailContent.mutationOptions());

  return useCallback(
    async (title: string, messages: ParsedMessage[]) => {
      const prepared = await Promise.all(
        messages.map(async (msg) => {
          const loadImages = shouldLoadEmailImages(settings?.settings, msg.sender?.email);
          const body = msg.decodedBody
            ? (
                await queryClient.fetchQuery(
                  emailContentQueryOptions({
                    messageId: msg.id,
                    html: msg.decodedBody,
                    shouldLoadImages: loadImages,
                    theme: 'light',
                    process,
                  }),
                )
              ).html
            : '';
          const tagIds = new Set(msg.tags?.map((t) => t.id));
          return {
            loadImages,
            message: {
              subject: msg.subject,
              sender: msg.sender,
              to: msg.to ?? [],
              cc: msg.cc ?? [],
              bcc: msg.bcc ?? [],
              date: formatDateTime(msg.receivedOn, { dateStyle: 'medium', timeStyle: 'short' }),
              labels: userLabels.filter((l) => l.id && tagIds.has(l.id)).map((l) => l.name),
              bodyHtml: body ? cleanHtml(body) : '',
              attachments: msg.attachments ?? [],
            },
          };
        }),
      );
      await printDocument(
        buildPrintDocument(
          title,
          prepared.map((p) => p.message),
          prepared.some((p) => p.loadImages),
        ),
      );
    },
    [queryClient, settings?.settings, userLabels, process],
  );
}
