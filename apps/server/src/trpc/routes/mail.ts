import {
  checkHolds,
  checkPostalAddress,
  checkSendTime,
  holdMail,
  ownMailbox,
  sendFromElsewhere,
} from './sending';
import {
  IGetThreadResponseSchema,
  IGetThreadsResponseSchema,
  type IGetThreadsResponse,
} from '../../lib/driver/types';
import { activeDriverProcedure, router, privateProcedure } from '../trpc';
import { learnWritingStyle } from '../../services/writing-style-service';
import { pickForwardedAttachments } from '../../lib/forward-attachments';
import { withThreadListSummaries } from '../../lib/thread-list-page';
import { isConnectionActive } from '../../lib/connection-status';
import { getZeroAgent, getZeroDB } from '../../lib/server-utils';
import { processEmailHtml } from '../../lib/email-processor';
import { notHeld, type DraftSource } from '../../lib/outbox';
import { withServerTiming } from '../../lib/server-timing';
import { defaultPageSize, FOLDERS } from '../../lib/utils';
import { serializedFileSchema } from '../../lib/schemas';
import type { DeleteAllSpamResponse } from '../../types';
import { mailProvider } from '../../lib/mail-providers';
import { ReasonError } from '../../lib/error-reasons';
import { tooLarge } from '../../lib/outreach/copies';
import { mailTypeOf } from '../../lib/mail-types';
import { logError } from '../../lib/log-error';
import { TRPCError } from '@trpc/server';
import { env } from '../../env';
import { z } from 'zod';

const senderSchema = z.object({
  name: z.string().optional(),
  email: z.string(),
});

// const getFolderLabelId = (folder: string) => {
//   // Handle special cases first
//   if (folder === 'bin') return 'TRASH';
//   if (folder === 'archive') return ''; // Archive doesn't have a specific label

//   // For other folders, convert to uppercase (same as database method)
//   return folder.toUpperCase();
// };

export const mailRouter = router({
  syncStatus: activeDriverProcedure.query(async ({ ctx }) => {
    const agent = await getZeroAgent(ctx.activeConnection.id);
    const progress = await agent.syncProgress();
    const quota =
      (await mailProvider(ctx.activeConnection.providerId).quota?.(ctx.activeConnection)) ?? null;
    return { ...progress, quota };
  }),
  labelSyncStatus: activeDriverProcedure.query(async ({ ctx }) => {
    const agent = await getZeroAgent(ctx.activeConnection.id);
    return agent.labelSyncStatus();
  }),
  retryLabelSync: activeDriverProcedure.mutation(async ({ ctx }) => {
    const agent = await getZeroAgent(ctx.activeConnection.id);
    await agent.retryLabelSync();
    return { queued: true };
  }),
  mailboxSyncStatus: activeDriverProcedure.query(async ({ ctx }) => {
    const agent = await getZeroAgent(ctx.activeConnection.id);
    return agent.mailboxSyncStatus();
  }),
  retryMailboxSync: activeDriverProcedure.mutation(async ({ ctx }) => {
    const agent = await getZeroAgent(ctx.activeConnection.id);
    await agent.retryMailboxSync();
    return { queued: true };
  }),
  unreadSyncStatus: activeDriverProcedure.query(async ({ ctx }) => {
    const agent = await getZeroAgent(ctx.activeConnection.id);
    return agent.unreadSyncStatus();
  }),
  retryUnreadSync: activeDriverProcedure.mutation(async ({ ctx }) => {
    const agent = await getZeroAgent(ctx.activeConnection.id);
    await agent.retryUnreadSync();
    return { queued: true };
  }),
  get: activeDriverProcedure
    .input(
      z.object({
        id: z.string(),
      }),
    )
    .output(IGetThreadResponseSchema)
    .query(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id, {
        initializeAuth: !isConnectionActive(activeConnection),
      });
      return withServerTiming(ctx.c, 'thread_read', () => agent.getThread(input.id, true));
    }),
  /** Body-free row data for a few threads in one call: the chat's bulk approval card. */
  threadSummaries: activeDriverProcedure
    .input(z.object({ ids: z.array(z.string()).max(defaultPageSize) }))
    .query(async ({ input, ctx }) =>
      (await getZeroAgent(ctx.activeConnection.id)).getThreadListSummaries(input.ids),
    ),
  sendingStatus: activeDriverProcedure.query(async ({ ctx }) =>
    (await getZeroAgent(ctx.activeConnection.id)).sendingStatus(),
  ),
  waitingOnReply: activeDriverProcedure.query(async ({ ctx }) =>
    (await getZeroAgent(ctx.activeConnection.id)).waitingOnReply(),
  ),
  count: activeDriverProcedure
    .output(
      z.array(
        z.object({
          count: z.number().optional(),
          label: z.string().optional(),
        }),
      ),
    )
    .query(async ({ ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return await agent.count();
    }),
  listThreads: activeDriverProcedure
    .input(
      z.object({
        folder: z.string().optional().default('inbox'),
        q: z.string().optional().default(''),
        maxResults: z.number().optional().default(defaultPageSize),
        cursor: z.string().optional().default(''),
        labelIds: z.array(z.string()).optional().default([]),
      }),
    )
    .output(IGetThreadsResponseSchema)
    .query(async ({ ctx, input }) => {
      const { folder, maxResults, cursor, q, labelIds } = input;
      const { activeConnection } = ctx;
      const { recentOnly } = mailProvider(activeConnection.providerId).capabilities;
      const agent = await getZeroAgent(activeConnection.id, {
        initializeAuth:
          !!q ||
          !!recentOnly ||
          folder === FOLDERS.DRAFT ||
          folder === FOLDERS.SNOOZED ||
          !isConnectionActive(activeConnection),
      });

      console.debug('[listThreads] input:', { folder, maxResults, cursor, q, labelIds });

      if (folder === FOLDERS.DRAFT) {
        console.debug('[listThreads] Listing drafts');
        const drafts = await agent.listDrafts({
          q,
          maxResults,
          pageToken: cursor,
        });
        console.debug('[listThreads] Drafts result:', drafts);
        return drafts;
      }

      type ThreadItem = IGetThreadsResponse['threads'][number];

      let threadsResponse: IGetThreadsResponse;

      // Apply folder-to-label mapping when no search query is provided
      const effectiveLabelIds = labelIds;

      if (q) {
        threadsResponse = await withServerTiming(ctx.c, 'thread_search', () =>
          agent.rawListThreads({
            query: q,
            maxResults,
            labelIds: effectiveLabelIds,
            pageToken: cursor,
            folder,
          }),
        );
      } else {
        threadsResponse = await withServerTiming(ctx.c, 'thread_list', () =>
          agent.listThreadsWithSummaries({
            folder,
            // query: q,
            maxResults,
            labelIds: effectiveLabelIds,
            pageToken: cursor,
          }),
        );
      }

      if (folder === FOLDERS.SNOOZED) {
        const nowTs = Date.now();
        const filtered: ThreadItem[] = [];

        console.debug('[listThreads] Filtering snoozed threads at', new Date(nowTs).toISOString());

        await Promise.all(
          threadsResponse.threads.map(async (t: ThreadItem) => {
            const keyName = `${t.id}__${activeConnection.id}`;
            try {
              const wakeAtIso = await env.snoozed_emails.get(keyName);
              if (!wakeAtIso) {
                // A search matches mail in any folder: only a wake time shows it is snoozed.
                if (!q) filtered.push(t);
                return;
              }

              const wakeAt = new Date(wakeAtIso).getTime();
              if (wakeAt > nowTs) {
                filtered.push(t);
                return;
              }

              console.debug('[UNSNOOZE_ON_ACCESS] Expired thread', t.id, {
                wakeAtIso,
                now: new Date(nowTs).toISOString(),
              });

              await agent.modifyLabels([t.id], ['INBOX'], ['SNOOZED']);
            } catch (error) {
              console.error('[UNSNOOZE_ON_ACCESS] Failed for', t.id, error);
              filtered.push(t);
            }
          }),
        );

        threadsResponse.threads = filtered;
        console.debug('[listThreads] Snoozed threads after filtering:', filtered.length);
      }

      // Row data for the whole page in one round trip (see ThreadListSummarySchema). Without
      // it every visible list row fetches its full thread via mail.get.
      if (q) {
        threadsResponse = await withServerTiming(ctx.c, 'thread_summaries', () =>
          withThreadListSummaries(threadsResponse, (ids) => agent.getThreadListSummaries(ids)),
        );
      }

      // Counts only: the response now carries subjects/senders/snippets, which must not hit logs.
      console.debug('[listThreads] Returning', {
        threads: threadsResponse.threads.length,
        withSummary: threadsResponse.threads.filter((t) => t.summary).length,
        hasNextPage: !!threadsResponse.nextPageToken,
      });
      return recentOnly
        ? { ...threadsResponse, ...(await agent.folderState(folder)) }
        : threadsResponse;
    }),
  /**
   * Inbox threads across every connected account, merged newest-first.
   *
   * Each account's thread store pages by `latest_received_on < cursor` (an ISO timestamp), so
   * one shared timestamp cursor pages all accounts consistently: fetch a page per account
   * older than the cursor, merge, keep the newest `maxResults`, and hand back the oldest kept
   * timestamp as the next cursor. Accounts that fail (e.g. need reauthorization) are skipped
   * and reported in `failedConnectionIds` instead of failing the whole page.
   */
  listUnifiedInbox: privateProcedure
    .input(
      z.object({
        maxResults: z.number().int().min(1).max(50).optional().default(defaultPageSize),
        cursor: z.string().optional().default(''),
      }),
    )
    .output(
      z.object({
        threads: z.array(
          IGetThreadsResponseSchema.shape.threads.element.extend({ connectionId: z.string() }),
        ),
        connections: z.array(
          z.object({
            id: z.string(),
            email: z.string(),
            name: z.string().nullable(),
            picture: z.string().nullable(),
            providerId: z.string(),
          }),
        ),
        failedConnectionIds: z.array(z.string()),
        nextPageToken: z.string().nullable(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { maxResults, cursor } = input;
      const db = await getZeroDB(ctx.sessionUser.id);
      const allConnections = await db.findManyConnections();
      const connections = allConnections.filter(isConnectionActive);

      const fallbackKey = cursor || new Date().toISOString();
      const results = await Promise.allSettled(
        connections.map(async (connection) => {
          const agent = await getZeroAgent(connection.id, { initializeAuth: false });
          const page = await agent.listThreadsWithSummaries({
            folder: FOLDERS.INBOX,
            maxResults,
            pageToken: cursor,
          });
          // Threads arrive sorted newest-first; a thread without a summary inherits its
          // predecessor's timestamp so it keeps its place in the merged order.
          let previousKey = fallbackKey;
          const threads = page.threads.map((thread) => {
            const summary = thread.summary ?? null;
            const receivedOn = summary?.latest?.receivedOn;
            const parsed = receivedOn ? new Date(receivedOn) : null;
            const sortKey =
              parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : previousKey;
            previousKey = sortKey;
            return { ...thread, summary, connectionId: connection.id, sortKey };
          });
          return { threads, hasMore: !!page.nextPageToken };
        }),
      );

      const failedConnectionIds = allConnections
        .filter((c) => !isConnectionActive(c))
        .map((c) => c.id);
      const merged: (IGetThreadsResponse['threads'][number] & {
        connectionId: string;
        sortKey: string;
      })[] = [];
      let anyHasMore = false;
      results.forEach((result, i) => {
        if (result.status === 'fulfilled') {
          merged.push(...result.value.threads);
          anyHasMore ||= result.value.hasMore;
        } else {
          console.warn('[listUnifiedInbox] Connection failed', connections[i].id, result.reason);
          failedConnectionIds.push(connections[i].id);
        }
      });

      merged.sort((a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : 0));
      const page = merged.slice(0, maxResults);
      const hasMore = anyHasMore || merged.length > page.length;
      const nextPageToken = hasMore && page.length > 0 ? page[page.length - 1].sortKey : null;

      return {
        threads: page.map(({ sortKey: _sortKey, ...thread }) => thread),
        connections: allConnections.map((c) => ({
          id: c.id,
          email: c.email,
          name: c.name ?? null,
          picture: c.picture ?? null,
          providerId: c.providerId,
        })),
        failedConnectionIds,
        nextPageToken,
      };
    }),
  markAsRead: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return agent.markAsRead(input.ids);
    }),
  markAsUnread: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return agent.markAsUnread(input.ids);
    }),
  markAsImportant: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return agent.modifyLabels(input.ids, ['IMPORTANT'], []);
    }),
  modifyLabels: activeDriverProcedure
    .input(
      z.object({
        threadId: z.string().array(),
        addLabels: z.string().array().optional().default([]),
        removeLabels: z.string().array().optional().default([]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      const { threadId, addLabels, removeLabels } = input;

      console.log(`Server: updateThreadLabels called for thread ${threadId}`);
      console.log(`Adding labels: ${addLabels.join(', ')}`);
      console.log(`Removing labels: ${removeLabels.join(', ')}`);

      const result = await agent.normalizeIds(threadId);
      const { threadIds } = result;

      if (threadIds.length) {
        await agent.modifyLabels(threadIds, addLabels, removeLabels);
        return { success: true };
      }

      console.log('Server: No label changes specified');
      return { success: false, error: 'No label changes specified' };
    }),

  toggleStar: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
        starred: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      const { threadIds } = await agent.normalizeIds(input.ids);

      if (!threadIds.length) {
        return { success: false, error: 'No thread IDs provided' };
      }

      return agent.setThreadsStarred(threadIds, input.starred);
    }),
  toggleImportant: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
        important: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      const { threadIds } = await agent.normalizeIds(input.ids);

      if (!threadIds.length) {
        return { success: false, error: 'No thread IDs provided' };
      }

      return agent.setThreadsImportant(threadIds, input.important);
    }),
  bulkStar: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return agent.modifyLabels(input.ids, ['STARRED'], []);
    }),
  bulkMarkImportant: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return agent.modifyLabels(input.ids, ['IMPORTANT'], []);
    }),
  bulkUnstar: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return agent.modifyLabels(input.ids, [], ['STARRED']);
    }),
  deleteAllSpam: activeDriverProcedure.mutation(async ({ ctx }): Promise<DeleteAllSpamResponse> => {
    const { activeConnection } = ctx;
    const agent = await getZeroAgent(activeConnection.id);
    try {
      return await agent.deleteAllSpam();
    } catch (error) {
      logError('deleteAllSpam', error, ctx.c);
      return { success: false, message: 'Failed to delete spam emails', count: 0 };
    }
  }),
  bulkUnmarkImportant: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return agent.modifyLabels(input.ids, [], ['IMPORTANT']);
    }),

  send: activeDriverProcedure
    .input(
      z.object({
        to: z.array(senderSchema),
        subject: z.string(),
        message: z.string(),
        attachments: z.array(serializedFileSchema).optional().default([]),
        headers: z.record(z.string(), z.string()).optional().default({}),
        cc: z.array(senderSchema).optional(),
        bcc: z.array(senderSchema).optional(),
        threadId: z.string().optional(),
        fromEmail: z.string().optional(),
        /** Another of the user's mailboxes to send from; the active one when left out. */
        connectionId: z.string().optional(),
        draftId: z.string().optional(),
        isForward: z.boolean().optional(),
        originalMessage: z.string().optional(),
        /** One of the person's signatures, or null for none; their pick for the mailbox when left out. */
        signatureId: z.string().nullable().optional(),
        /**
         * The app leaves signing to the server. shortcut: a tab open since before that puts the
         * person's own signature in `message` itself; drop this once none are left.
         */
        serverSigns: z.boolean().default(false),
        replyToMessageId: z.string().optional(),
        /** Original attachments to carry over on a forward, matched by file name and size. */
        forwardAttachments: z
          .array(z.object({ filename: z.string(), size: z.number().optional() }))
          .optional(),
        /** Send later, at this time. */
        scheduledAt: z.string().datetime({ offset: true }).optional(),
        /** Hold it for the person's undo time first; the reply then says what to undo. */
        undo: z.boolean().optional(),
        /** The app's id for this press of Send: held mail sent again with it is held once. */
        sendId: z.string().uuid().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { draftId, forwardAttachments, connectionId, undo, sendId, serverSigns, ...mail } =
        input;
      if (!serverSigns) mail.signatureId = null;
      const sendFrom = await ownMailbox(ctx, connectionId);
      if (!isConnectionActive(sendFrom)) throw new ReasonError('mailboxNotFound');
      if (mail.scheduledAt) checkSendTime(sendFrom.providerId, mail.scheduledAt);
      const providerSchedules = !!mailProvider(sendFrom.providerId).capabilities.sending?.schedule;
      const holds = mail.scheduledAt ? !providerSchedules : undo;
      if (holds) checkHolds(sendFrom.providerId, mail.scheduledAt ? 'later' : 'undo');
      await checkPostalAddress(sendFrom);
      const agent = await getZeroAgent(sendFrom.id);

      if (mail.isForward && mail.replyToMessageId && forwardAttachments?.length) {
        const original = await agent.getMessageAttachments(mail.replyToMessageId);
        const carried = pickForwardedAttachments(original ?? [], forwardAttachments);
        if (carried.length < forwardAttachments.length) {
          throw new ReasonError('forwardAttachmentsMissing');
        }
        mail.attachments = [
          ...mail.attachments,
          ...carried.map((a) => ({
            name: a.filename,
            type: a.mimeType || 'application/octet-stream',
            size: a.size,
            lastModified: Date.now(),
            base64: a.body,
            forwarded: true,
          })),
        ];
      }

      // While its writer is there; `sendCopies` checks again, with what each copy adds.
      if (
        mailTypeOf(sendFrom).unsubscribeLink &&
        tooLarge(mail, mailProvider(sendFrom.providerId).capabilities.largestEmailMB)
      )
        throw new ReasonError('emailTooLarge');

      // A draft lives in the active mailbox; sending it from another one sends a copy.
      const home = sendFrom === ctx.activeConnection ? undefined : ctx.activeConnection.id;
      const ownDraft = home ? undefined : draftId;
      const deliver = async (source?: DraftSource) => {
        if (holds) return holdMail(agent, mail, { draftId: ownDraft, source, sendId });
        const sent = notHeld(
          await (ownDraft ? agent.sendDraft(ownDraft, mail) : agent.create(mail, home)),
        );
        return sent && 'waiting' in sent ? sent.waiting : null;
      };
      // Only a held email can be asked for again: any other try is a send of its own.
      const held =
        draftId && !ownDraft
          ? await sendFromElsewhere(
              agent,
              { mailboxId: ctx.activeConnection.id, draftId },
              holds ? sendId : undefined,
              deliver,
            )
          : await deliver();

      // Held mail is learned from once it went (the mailbox's outbox).
      if (!held) ctx.c.executionCtx.waitUntil(learnWritingStyle(sendFrom, mail.message));
      return { success: true, held };
    }),
  /** Asks a mailing list, by email, to take the person off it. Nobody wrote it, so it is unsigned. */
  unsubscribe: activeDriverProcedure
    .input(
      z.object({
        // One address; the part before @ can hold anything a list puts there, such as "leave+a=b".
        emailAddress: z
          .string()
          .trim()
          .max(320)
          .regex(/^[^\s@,;<>"]+@[^\s@,;<>"]+$/),
        subject: z.string().trim().max(1000),
        /** Which of the mailbox's addresses the list writes to. */
        fromEmail: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const agent = await getZeroAgent(ctx.activeConnection.id);
      const sent = await agent.create({
        fromEmail: input.fromEmail,
        to: [{ email: input.emailAddress, name: input.emailAddress }],
        subject: input.subject || 'Unsubscribe Request',
        message: 'Please unsubscribe this address from this mailing list.',
        attachments: [],
        headers: {},
        writtenByApp: true,
      });
      notHeld(sent);
    }),
  delete: activeDriverProcedure
    .input(
      z.object({
        id: z.string(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return agent.delete(input.id);
    }),
  bulkDelete: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return agent.bulkDelete(input.ids);
    }),
  bulkArchive: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return agent.modifyLabels(input.ids, [], ['INBOX']);
    }),
  bulkMute: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return agent.modifyLabels(input.ids, ['MUTE'], []);
    }),
  getEmailAliases: activeDriverProcedure.query(async ({ ctx }) => {
    const { activeConnection } = ctx;
    const agent = await getZeroAgent(activeConnection.id);
    return agent.getEmailAliases();
  }),
  snoozeThreads: activeDriverProcedure
    .input(
      z.object({
        ids: z.string().array(),
        wakeAt: z.string(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);

      if (!input.ids.length) {
        return { success: false, error: 'No thread IDs provided' };
      }

      const wakeAtDate = new Date(input.wakeAt);
      if (wakeAtDate <= new Date()) {
        return { success: false, error: 'Snooze time must be in the future' };
      }

      await agent.modifyLabels(input.ids, ['SNOOZED'], ['INBOX']);

      const wakeAtIso = wakeAtDate.toISOString();
      await Promise.all(
        input.ids.map((threadId) =>
          env.snoozed_emails.put(`${threadId}__${activeConnection.id}`, wakeAtIso, {
            metadata: { wakeAt: wakeAtIso },
          }),
        ),
      );

      return { success: true };
    }),
  unsnoozeThreads: activeDriverProcedure
    .input(
      z.object({
        ids: z.array(z.string().min(1)).nonempty(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      if (!input.ids.length) return { success: false, error: 'No thread IDs' };
      await agent.modifyLabels(input.ids, ['INBOX'], ['SNOOZED']);
      return { success: true };
    }),
  getMessageAttachments: activeDriverProcedure
    .input(
      z.object({
        messageId: z.string(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { activeConnection } = ctx;
      const agent = await getZeroAgent(activeConnection.id);
      return agent.getMessageAttachments(input.messageId) as Promise<
        {
          filename: string;
          mimeType: string;
          size: number;
          attachmentId: string;
          headers: {
            name: string;
            value: string;
          }[];
          body: string;
        }[]
      >;
    }),
  processEmailContent: privateProcedure
    .input(
      z.object({
        html: z.string(),
        shouldLoadImages: z.boolean(),
        theme: z.enum(['light', 'dark']),
      }),
    )
    .mutation(async ({ input }) => {
      try {
        const { processedHtml, hasBlockedImages } = processEmailHtml({
          html: input.html,
          shouldLoadImages: input.shouldLoadImages,
          theme: input.theme,
        });

        return {
          processedHtml,
          hasBlockedImages,
        };
      } catch (error) {
        console.error('Error processing email content:', error);
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to process email content',
        });
      }
    }),
});
