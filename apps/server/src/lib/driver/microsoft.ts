import { markNeedsReconnect, FatalErrors, sanitizeContext, StandardizedError } from './utils';
import type { FileAttachment, Message, User } from '@microsoft/microsoft-graph-types';
import { Client, RetryHandlerOptions } from '@microsoft/microsoft-graph-client';
import type { IOutgoingMessage, Label, ParsedMessage } from '../../types';
import { outlookLogin, type OutlookSettings } from '../outlook/login';
import { OutlookMailbox, type RawCopies } from '../outlook/mailbox';
import type { MailManager, ManagerConfig, SendFate } from './types';
import { sanitizeTipTapHtml } from '../sanitize-tip-tap-html';
import { buildOutgoingMime, crlf } from './outgoing-mime';
import { withoutSignatures } from '../signed-part';
import type { CreateDraftData } from '../schemas';
import { httpFate, judged } from './send-fate';
import { stableId } from '../imap/imap-store';
import { LASTING_IDS } from '../outlook/sync';
import * as he from 'he';

/** The token endpoint's error reaches here inside a longer message; Graph's own is a 401. */
const isRefused = (error: { message?: string; statusCode?: number }) =>
  error.statusCode === 401 || FatalErrors.some((fatal) => error.message?.includes(fatal));

/** Graph's client repeats a call that failed with 503 or 504; a send may have gone through. */
const ONCE = [new RetryHandlerOptions(undefined, 0)];

/** Graph's JSON holds only `x-` headers; createReply sets the two that name the answered message. */
const HELD_WITHOUT_MIME = /^(x-|(in-reply-to|references)$)/i;
const needsMime = ({ headers }: IOutgoingMessage) =>
  Object.entries(headers ?? {}).some(([name, value]) => value && !HELD_WITHOUT_MIME.test(name));

/** A 404 may be about the message it just sent and moved. */
export const graphFate = (error: unknown): SendFate => {
  if (isRefused(Object(error))) return { is: 'notSent', reason: 'reconnect' };
  const { statusCode } = Object(error) as { statusCode?: number };
  return statusCode === 404 ? { is: 'maybeSent' } : httpFate(Number(statusCode));
};

export class OutlookMailManager implements MailManager {
  private graphClient: Client;
  private opened?: OutlookMailbox;
  /** `marked`: the mailbox asks for a reconnect, which opens it anew. */
  private login: 'fine' | 'refused' | 'marked' = 'fine';

  constructor(public config: ManagerConfig<OutlookSettings & { raws?: RawCopies }>) {
    // With this mailbox's own login: a person may have several Outlook accounts.
    this.graphClient = Client.initWithMiddleware({
      authProvider: { getAccessToken: outlookLogin(config, this.getScope().split(' ')) },
      fetchOptions: { headers: { Prefer: LASTING_IDS } },
    });
    const { storage, settings } = config;
    if (storage && settings?.raws)
      this.opened = new OutlookMailbox(this.graphClient, storage, settings.raws);
  }

  /** The mail itself; a driver made from a login alone has none. */
  private get mailbox() {
    if (!this.opened) throw new Error('This Outlook mailbox is not open');
    return this.opened;
  }

  public getScope(): string {
    return [
      'https://graph.microsoft.com/User.Read',
      'https://graph.microsoft.com/Mail.ReadWrite',
      'https://graph.microsoft.com/Mail.Send',
      'offline_access',
    ].join(' ');
  }
  public getAttachment(messageId: string, attachmentId: string) {
    return this.withErrorHandler(
      'getAttachment',
      () => this.mailbox.attachment(messageId, attachmentId),
      { messageId, attachmentId },
    );
  }
  public getMessageAttachments(
    messageId: string,
    options?: { fresh?: boolean; includeInline?: boolean },
  ) {
    return this.withErrorHandler(
      'getMessageAttachments',
      () => this.mailbox.attachments(messageId, options?.includeInline),
      { messageId },
    );
  }

  // ---------------------------------------------------------------- import

  async syncMailbox() {
    const done = { complete: true, fetched: 0 };
    if (this.login === 'marked') return done;
    try {
      const result = await this.mailbox.sync.run();
      this.login = 'fine';
      return result;
    } catch (error) {
      if (!isRefused(Object(error))) throw error;
      if (await this.loginRefused()) return done;
      // Said without Microsoft's own word for it: on that the mailbox is signed out, whichever
      // login it was given since.
      throw new Error('Microsoft refused the login');
    }
  }

  get syncPauseMs() {
    return this.opened?.sync.pauseMs;
  }

  /** The mailbox is opened anew, perhaps with another login: the old one's pause is over. */
  async dispose() {
    this.opened?.sync.endPause();
  }

  pendingThreadChanges(limit: number) {
    // They can't be read now, and asking again at once would not help.
    if (this.login !== 'fine' || this.mailbox.readsPaused) return [];
    return this.mailbox.store.dirtyThreads(limit);
  }

  acknowledgeThreadChanges(threadIds: string[]) {
    this.mailbox.store.clearDirty(threadIds);
  }

  takeNewMailThreads() {
    return this.mailbox.store.takeNewMail();
  }

  private async loginRefused() {
    const marked = await markNeedsReconnect('microsoft', this.config.auth);
    this.login = marked ? 'marked' : 'refused';
    // By the time the person signs in again this driver may be unloaded.
    await this.dispose();
    return marked;
  }

  /** A draft's files, as Graph has them: a draft changes too often to keep a copy. */
  private async draftAttachments(draftId: string, includeInline?: boolean) {
    const files: (FileAttachment & { '@odata.type'?: string })[] = [];
    let next: string | undefined = `/me/messages/${draftId}/attachments`;
    while (next) {
      const page: {
        value: (FileAttachment & { '@odata.type'?: string })[];
        '@odata.nextLink'?: string;
      } = await this.graphClient.api(next).get();
      files.push(...page.value);
      next = page['@odata.nextLink'];
    }
    if (
      includeInline &&
      files.some((file) => file['@odata.type'] !== '#microsoft.graph.fileAttachment')
    )
      throw new Error(
        'This message contains attachments that cannot be copied safely. Forward it in the mailbox UI.',
      );
    return files
      .filter(
        (file) =>
          file['@odata.type'] === '#microsoft.graph.fileAttachment' &&
          (includeInline || !file.isInline),
      )
      .map((file) => ({
        filename: file.name ?? '',
        mimeType: file.contentType ?? 'application/octet-stream',
        size: file.size ?? 0,
        attachmentId: file.id ?? '',
        headers: file.contentId ? [{ name: 'Content-ID', value: file.contentId }] : [],
        body: file.contentBytes ?? '',
      }));
  }

  public getEmailAliases() {
    return this.withErrorHandler('getEmailAliases', async () => {
      const user: User = await this.graphClient.api('/me').select('mail,userPrincipalName').get();
      const primaryEmail = user.mail || user.userPrincipalName || '';

      const aliases: { email: string; name?: string; primary?: boolean }[] = [
        { email: primaryEmail, primary: true },
      ];

      return aliases;
    });
  }
  public markAsRead(messageIds: string[]) {
    return this.withErrorHandler(
      'markAsRead',
      async () => {
        await this.mailbox.modifyLabels(messageIds, { addLabels: [], removeLabels: ['UNREAD'] });
      },
      { messageIds },
    );
  }
  public markAsUnread(messageIds: string[]) {
    return this.withErrorHandler(
      'markAsUnread',
      async () => {
        await this.mailbox.modifyLabels(messageIds, { addLabels: ['UNREAD'], removeLabels: [] });
      },
      { messageIds },
    );
  }
  public getUserInfo() {
    return this.withErrorHandler(
      'getUserInfo',
      async () => {
        const user: User = await this.graphClient
          .api('/me')
          .select('id,displayName,userPrincipalName,mail')
          .get();

        const photoUrl = '';
        try {
          // Requires separate fetching logic
        } catch (error: unknown) {
          console.warn(
            'Could not fetch user photo:',
            error instanceof Error ? error.message : 'Unknown error',
          );
        }

        const info = {
          address: user.mail || user.userPrincipalName || '',
          name: user.displayName || '',
          photo: photoUrl,
        };

        return info;
      },
      {},
    );
  }
  public getTokens<T>(code: string) {
    return this.withErrorHandler(
      'getTokens',
      async () => {
        const tokens = {
          accessToken: this.config.auth?.accessToken,
          refreshToken: this.config.auth?.refreshToken,
        };
        return { tokens } as T;
      },
      { code },
    );
  }
  public count() {
    return this.withErrorHandler('count', () => this.mailbox.count());
  }
  public list(params: Parameters<OutlookMailbox['list']>[0]) {
    const { folder, maxResults, pageToken } = params;
    return this.withErrorHandler('list', () => this.mailbox.list(params), {
      folder,
      maxResults,
      pageToken,
    });
  }
  folderState(folder: string) {
    return this.withErrorHandler('folderState', () => this.mailbox.folderState(folder), { folder });
  }
  public get(id: string) {
    return this.withErrorHandler('get', () => this.mailbox.thread(id), { id });
  }
  public create(data: IOutgoingMessage) {
    return judged(
      this.withErrorHandler(
        'create',
        async () => {
          if (needsMime(data)) return this.sendMime(data);

          // Replies/forwards go through createReply/createForward so Exchange sets
          // In-Reply-To/References and files them in the right conversation.
          if (data.replyToMessageId) {
            await this.sendAsReply(data.replyToMessageId, data);
            return {};
          }

          const messagePayload = await this.parseOutgoingOutlook(data);

          const res = await this.graphClient.api('/me/sendMail').middlewareOptions(ONCE).post({
            message: messagePayload,
            saveToSentItems: true,
          });

          return res;
        },
        { data, email: this.config.auth?.email },
      ),
      graphFate,
    );
  }
  public delete(id: string) {
    return this.withErrorHandler('delete', () => this.mailbox.delete(id), { id });
  }
  public normalizeIds(ids: string[]) {
    return this.withSyncErrorHandler(
      'normalizeIds',
      () => {
        const messageIds: string[] = ids.map((id) =>
          id.startsWith('thread:') ? id.substring(7) : id,
        );
        return { threadIds: messageIds }; // Renamed from threadIds to messageIds conceptually
      },
      { ids },
    );
  }
  public modifyLabels(
    messageIds: string[],
    options: { addLabels: string[]; removeLabels: string[] },
  ) {
    return this.withErrorHandler(
      'modifyLabels',
      () => this.mailbox.modifyLabels(messageIds, options),
      { messageIds, options },
    );
  }
  applyTagLabels(threadIds: string[], addLabels: string[], removeLabels: string[]) {
    return this.withErrorHandler(
      'applyTagLabels',
      () => this.mailbox.applyTags(threadIds, addLabels, removeLabels),
      { threadIds, addLabels, removeLabels },
    );
  }
  public sendDraft(draftId: string, data: IOutgoingMessage) {
    return judged(
      this.withErrorHandler(
        'sendDraft',
        async () => {
          if (needsMime(data)) {
            await this.sendMime(data);
            await this.dropReplacedDraft(draftId);
            return;
          }

          if (data.replyToMessageId) {
            // Drafts saved before replies were created via createReply are standalone messages;
            // sending them would start a new conversation. Re-create those as proper replies.
            const existing: Message | null = await this.graphClient
              .api(`/me/messages/${draftId}`)
              .select('id,conversationId')
              .get()
              .catch(() => null);
            const threaded =
              !!existing?.conversationId &&
              !!data.threadId &&
              stableId('t', existing.conversationId) === data.threadId;
            if (!threaded) {
              await this.sendAsReply(data.replyToMessageId, data);
              await this.dropReplacedDraft(draftId);
              return;
            }
          }

          // The saved draft can be up to one autosave behind; send exactly what the user sees.
          const options = { keepExistingInline: !!data.isForward };
          try {
            await this.fillDraft(draftId, data, options);
            await this.graphClient
              .api(`/me/messages/${draftId}/send`)
              .middlewareOptions(ONCE)
              .post({});
          } catch (error) {
            // Exchange sends the draft itself: left signed, it would be signed again next time. One
            // that may be on its way must keep its signatures.
            if (data.unsigned !== undefined && graphFate(error).is !== 'maybeSent')
              await this.fillDraft(draftId, { ...data, message: data.unsigned }, options).catch(
                (failed: unknown) =>
                  console.warn('Failed to take the signature off a draft', failed),
              );
            throw error;
          }
        },
        { draftId, data },
      ),
      graphFate,
    );
  }

  /** Sends the whole message as we write it: the only way to keep a header Graph's JSON refuses. */
  private async sendMime(data: IOutgoingMessage) {
    const headers = { ...data.headers };
    const answers = Object.keys(headers).some(
      (name) => name.toLowerCase() === 'in-reply-to' && headers[name],
    );
    if (data.replyToMessageId && !data.isForward && !answers)
      Object.assign(headers, this.opened?.answerHeaders(data.replyToMessageId));
    const { raw } = await buildOutgoingMime(
      { ...data, headers },
      { defaultFrom: this.config.auth.email },
    );
    return this.graphClient
      .api('/me/sendMail')
      .middlewareOptions(ONCE)
      .header('Content-Type', 'text/plain')
      .post(Buffer.from(crlf(raw)).toString('base64'));
  }

  /** The email has gone out by then: a draft left behind must not fail it. */
  private async dropReplacedDraft(draftId: string) {
    await this.graphClient
      .api(`/me/messages/${draftId}`)
      .delete()
      .catch((error: unknown) => console.warn('Failed to delete replaced draft', error));
  }

  /** Create a reply/forward draft of `originalId`, fill it with `data`, and send it. */
  private async sendAsReply(originalId: string, data: IOutgoingMessage) {
    const draftId = await this.createReplyDraft(originalId, !!data.isForward);
    try {
      await this.fillDraft(draftId, data, { keepExistingInline: !!data.isForward });
      await this.graphClient.api(`/me/messages/${draftId}/send`).middlewareOptions(ONCE).post({});
    } catch (error) {
      await this.graphClient
        .api(`/me/messages/${draftId}`)
        .delete()
        .catch(() => undefined);
      throw error;
    }
  }

  /** `original`: what the app knows the message by. */
  private async createReplyDraft(original: string, isForward: boolean) {
    const id = this.opened?.graphId(original) ?? original;
    const draft: Message = await this.graphClient
      .api(`/me/messages/${id}/${isForward ? 'createForward' : 'createReply'}`)
      .post({});
    if (!draft?.id) throw new Error('Failed to create reply draft');
    return draft.id;
  }

  /**
   * Overwrite a draft's subject, recipients, body and attachments. Our body already contains the
   * quoted/forwarded original, so it replaces whatever Exchange generated.
   */
  private async fillDraft(
    draftId: string,
    data: IOutgoingMessage,
    options: { keepExistingInline: boolean },
  ) {
    const { attachments, ...message } = await this.parseOutgoingOutlook(data);
    await this.graphClient.api(`/me/messages/${draftId}`).patch(message);
    await this.syncDraftAttachments(draftId, attachments ?? [], options);
  }

  /**
   * Make the draft's attachments match `desired` (by file name), uploading only what's
   * missing. Graph can't PATCH the attachments collection, so this is list/delete/post.
   * Forward drafts keep Exchange's copies of the original's inline images so the quoted body
   * still renders.
   */
  private async syncDraftAttachments(
    draftId: string,
    desired: NonNullable<Message['attachments']>,
    options: { keepExistingInline: boolean },
  ) {
    const existingRes: { value: (FileAttachment & { isInline?: boolean })[] } =
      await this.graphClient
        .api(`/me/messages/${draftId}/attachments`)
        .select('id,name,size,isInline,contentType')
        .get();
    const existing = existingRes.value ?? [];
    const desiredByName = new Map(
      (desired as FileAttachment[]).map((a) => [a.name ?? '', a] as const),
    );

    for (const att of existing) {
      if (!att.id) continue;
      if (att.isInline && options.keepExistingInline) continue;
      const wanted = desiredByName.get(att.name ?? '');
      // Sizes reported by Graph include encoding overhead, so match on name and keep
      // regular attachments that are still wanted; re-upload inline images (their cids change).
      if (
        wanted &&
        !att.isInline &&
        !(wanted as FileAttachment & { isInline?: boolean }).isInline
      ) {
        desiredByName.delete(att.name ?? '');
        continue;
      }
      await this.graphClient.api(`/me/messages/${draftId}/attachments/${att.id}`).delete();
    }

    for (const att of desiredByName.values()) {
      await this.graphClient.api(`/me/messages/${draftId}/attachments`).post(att);
    }
  }

  public listThreadDrafts(threadId: string) {
    return this.withErrorHandler('listThreadDrafts', () => this.mailbox.threadDrafts(threadId), {
      threadId,
    });
  }

  public deleteDraft(draftId: string) {
    return this.withErrorHandler(
      'deleteDraft',
      async () => {
        await this.graphClient.api(`/me/messages/${draftId}`).delete();
      },
      { draftId },
    );
  }
  public getDraft(draftId: string, options?: { includeInline?: boolean }) {
    return this.withErrorHandler(
      'getDraft',
      async () => {
        const draftMessage: Message = await this.graphClient
          .api(`/me/messages/${draftId}`) // Drafts are messages in the drafts folder
          .select(
            'id,subject,body,from,toRecipients,ccRecipients,bccRecipients,isDraft,conversationId,internetMessageHeaders',
          )
          .get();

        if (!draftMessage?.isDraft) {
          throw new Error('Draft not found');
        }

        const parsedDraft = this.parseOutlookDraft(draftMessage);
        if (!parsedDraft) {
          throw new Error('Failed to parse draft');
        }

        // Include attachment contents: the composer re-saves the draft with whatever files it
        // holds, so a draft opened without them would lose its attachments on the next save.
        const attachments = await this.draftAttachments(draftId, options?.includeInline);

        const { content } = parsedDraft;
        return { ...parsedDraft, content: content && withoutSignatures(content), attachments };
      },
      { draftId },
    );
  }
  public listDrafts(params: { q?: string; maxResults?: number; pageToken?: string }) {
    const { q, maxResults = 20, pageToken } = params;
    return this.withErrorHandler(
      'listDrafts',
      async () => {
        if (pageToken) {
          const next = new URL(pageToken);
          if (
            next.protocol !== 'https:' ||
            next.hostname !== 'graph.microsoft.com' ||
            next.username ||
            next.password ||
            next.port ||
            next.hash ||
            !/^\/v1\.0\/me\/mailfolders\/drafts\/messages$/i.test(next.pathname)
          )
            throw new Error('Invalid draft pagination cursor');
        }
        let request = this.graphClient.api(pageToken || '/me/mailfolders/drafts/messages');

        // if (q) {
        //   request = request.search(`"${q}"`);
        // }

        if (!pageToken)
          request = request.select(
            'id,conversationId,subject,from,toRecipients,ccRecipients,bccRecipients,sentDateTime,receivedDateTime,isRead,internetMessageId',
          );
        // request = request.orderby('receivedDateTime desc');
        if (!pageToken) request = request.top(maxResults);

        const res = await request.get();

        const draftMessages: Message[] = res.value;
        const nextPageLink: string | undefined = res['@odata.nextLink'];

        const drafts = await Promise.all(
          draftMessages.map(async (message) => {
            if (!message.id) return null;
            try {
              const parsed = this.parseOutlookMessage(message);
              return {
                ...parsed,
                id: message.id,
                threadId: message.conversationId
                  ? stableId('t', message.conversationId)
                  : message.id,
                receivedOn: message.receivedDateTime || new Date().toISOString(),
              };
            } catch (error) {
              console.error('Error parsing draft message:', error);
              return null;
            }
          }),
        );

        const sortedDrafts = drafts
          .filter((draft) => draft !== null)
          .sort((a, b) => {
            const dateA = new Date(a?.receivedOn || new Date()).getTime();
            const dateB = new Date(b?.receivedOn || new Date()).getTime();
            return dateB - dateA;
          });

        return {
          threads: sortedDrafts.map((draft) => ({
            id: draft.id,
            historyId: null,
            $raw: draft,
          })),
          nextPageToken: nextPageLink || null,
        };
      },
      { q, maxResults, pageToken },
    );
  }
  public createDraft(data: CreateDraftData) {
    return this.withErrorHandler(
      'createDraft',
      async () => {
        const { html: message, inlineImages } = await sanitizeTipTapHtml(data.message);

        const toAddressList = (value: string | undefined) =>
          (value ? value.split(', ') : []).filter(Boolean).map((recipient) => {
            const match = recipient.match(/^(.*?)\s*<([^>]+)>$/);
            return {
              emailAddress: match
                ? { name: match[1]?.replace(/^"|"$/g, '') || undefined, address: match[2] }
                : { address: recipient },
            };
          });

        const outlookMessage: Message = {
          subject: data.subject,
          body: {
            contentType: 'html',
            content: message || '',
          },
          toRecipients: toAddressList(data.to),
          ccRecipients: toAddressList(data.cc),
          bccRecipients: toAddressList(data.bcc),
        };

        const attachments: FileAttachment[] = [
          ...inlineImages.map(
            (image) =>
              ({
                '@odata.type': '#microsoft.graph.fileAttachment',
                name: image.cid,
                contentType: image.mimeType,
                contentBytes: image.data,
                contentId: image.cid,
                isInline: true,
              }) as FileAttachment,
          ),
          ...(data.attachments ?? []).map(
            (file) =>
              ({
                '@odata.type': '#microsoft.graph.fileAttachment',
                name: file.name,
                contentType: file.type || 'application/octet-stream',
                contentBytes: file.base64,
              }) as FileAttachment,
          ),
        ];

        let id = data.id ?? undefined;
        if (id) {
          await this.graphClient.api(`/me/messages/${id}`).patch(outlookMessage);
        }

        if (!id) {
          if (data.replyToMessageId) {
            // A real reply draft: lives in the conversation and carries threading headers.
            id = await this.createReplyDraft(data.replyToMessageId, !!data.isForward);
            await this.graphClient.api(`/me/messages/${id}`).patch(outlookMessage);
          } else {
            const res: Message = await this.graphClient
              .api('/me/mailfolders/drafts/messages')
              .post(outlookMessage);
            id = res.id ?? undefined;
          }
        }
        if (!id) throw new Error('Failed to save draft');

        await this.syncDraftAttachments(id, attachments, {
          keepExistingInline: !!data.isForward && inlineImages.length === 0,
        });

        return { id };
      },
      { data },
    );
  }
  public getUserLabels() {
    return this.withErrorHandler('getUserLabels', () => this.mailbox.labels());
  }
  public getLabel(id: string) {
    return this.withErrorHandler('getLabel', () => this.mailbox.label(id), { id });
  }
  public createLabel({ name }: { name: string }, options?: { kind?: 'tag' | 'folder' }) {
    return this.withErrorHandler(
      'createLabel',
      () => this.mailbox.createLabel(name, options?.kind),
      { name },
    );
  }
  public updateLabel(id: string, { name }: { name: string }) {
    return this.withErrorHandler('updateLabel', () => this.mailbox.renameLabel(id, name), { id });
  }
  public deleteLabel(id: string) {
    return this.withErrorHandler('deleteLabel', () => this.mailbox.deleteLabel(id), { id });
  }
  public async revokeToken(token: string) {
    if (!token) return false;

    try {
      console.warn(
        'Revoking Microsoft refresh tokens requires MSAL or specific Azure AD endpoints, not a direct Graph API call. This method is a placeholder.',
      );
      return false;
    } catch (error: unknown) {
      console.error(
        'Failed to revoke Microsoft token:',
        error instanceof Error ? error.message : 'Unknown error',
      );
      return false;
    }
  }

  public deleteAllSpam() {
    return this.withErrorHandler('deleteAllSpam', () => this.mailbox.deleteAllSpam());
  }

  private parseOutlookMessage({
    id,
    conversationId, // Use conversationId as threadId equivalent
    subject,
    bodyPreview, // Snippet equivalent
    isRead,
    from,
    toRecipients,
    ccRecipients,
    bccRecipients,
    receivedDateTime,
    internetMessageId,
    categories, // Outlook categories map to tags
    // headers, // Array of Header objects (name, value), doesn't exist in Outlook
  }: Message): Omit<
    ParsedMessage,
    'body' | 'processedHtml' | 'blobUrl' | 'totalReplies' | 'attachments'
  > {
    const receivedOn = receivedDateTime || new Date().toISOString();
    const sender = from?.emailAddress
      ? {
          name: from.emailAddress.name || '',
          email: from.emailAddress.address || '',
        }
      : { name: 'Unknown', email: 'unknown@example.com' };

    const to =
      toRecipients?.map((rec) => ({
        name: rec.emailAddress?.name || '',
        email: rec.emailAddress?.address || '',
      })) || [];

    const cc =
      ccRecipients?.map((rec) => ({
        name: rec.emailAddress?.name || '',
        email: rec.emailAddress?.address || '',
      })) || null;

    const bcc =
      bccRecipients?.map((rec) => ({
        name: rec.emailAddress?.name || '',
        email: rec.emailAddress?.address || '',
      })) || [];

    const tags: Label[] =
      (categories || []).map((cat) => ({
        id: cat,
        name: cat,
        type: 'category',
        color: {
          backgroundColor: '',
          textColor: '',
        },
      })) || [];

    let references: string | undefined;
    let inReplyTo: string | undefined;
    let listUnsubscribe: string | undefined;
    let listUnsubscribePost: string | undefined;
    let replyTo: string | undefined;

    // TODO: use headers if available
    // if (headers) {
    //   const referencesHeader = headers.find((h) => h.name?.toLowerCase() === 'references');
    //   if (referencesHeader) references = referencesHeader.value || undefined;

    //   const inReplyToHeader = headers.find((h) => h.name?.toLowerCase() === 'in-reply-to');
    //   if (inReplyToHeader) inReplyTo = inReplyToHeader.value || undefined;

    //   const listUnsubscribeHeader = headers.find(
    //     (h) => h.name?.toLowerCase() === 'list-unsubscribe',
    //   );
    //   if (listUnsubscribeHeader) listUnsubscribe = listUnsubscribeHeader.value || undefined;

    //   const listUnsubscribePostHeader = headers.find(
    //     (h) => h.name?.toLowerCase() === 'list-unsubscribe-post',
    //   );
    //   if (listUnsubscribePostHeader)
    //     listUnsubscribePost = listUnsubscribePostHeader.value || undefined;

    //   const replyToHeader = headers.find((h) => h.name?.toLowerCase() === 'reply-to');
    //   if (replyToHeader) replyTo = replyToHeader.value || undefined;
    // }

    // TLS status is difficult to determine reliably from typical Graph message properties.
    // You'd need to examine "Received" headers if available and parse them, similar to the Gmail logic.
    // The `wasSentWithTLS` utility would need to be adapted or rewritten for Outlook header formats.
    const tls = false; // Placeholder - needs proper header parsing

    return {
      id: id || 'ERROR',
      bcc,
      threadId: conversationId || id || '',
      title: bodyPreview ? he.decode(bodyPreview).trim() : 'ERROR',
      tls: tls,
      tags: tags,
      listUnsubscribe,
      listUnsubscribePost,
      replyTo,
      references,
      inReplyTo,
      sender,
      unread: !isRead,
      to,
      cc,
      receivedOn: receivedOn.toString(),
      subject: subject ? he.decode(subject).trim() : '(no subject)',
      messageId: internetMessageId || id || 'ERROR',
    };
  }
  private async parseOutgoingOutlook({
    to,
    subject,
    message,
    attachments,
    cc,
    bcc,
    originalMessage,
  }: IOutgoingMessage): Promise<Message> {
    // Outlook Graph API expects a Message object structure for sending/creating drafts
    const { html: processedMessage, inlineImages } = await sanitizeTipTapHtml(message.trim());
    const outlookMessage: Message = {
      subject: subject,
      body: {
        contentType: 'html',
        // Same as the Gmail driver: the quoted/forwarded original goes after the user's text.
        content: originalMessage ? `${processedMessage}${originalMessage}` : processedMessage,
      },
      toRecipients:
        to?.map((rec) => ({
          emailAddress: {
            name: rec.name || '',
            address: rec.email,
          },
        })) || [],
      ccRecipients:
        cc?.map((rec) => ({
          emailAddress: {
            name: rec.name || '',
            address: rec.email,
          },
        })) || undefined,
      bccRecipients:
        bcc?.map((rec) => ({
          emailAddress: {
            name: rec.name || '',
            address: rec.email,
          },
        })) || undefined,
      // from, sender properties are often handled automatically by Graph based on auth
      // or require specific permissions (Send as, Send on behalf of) and different payload structure.
      // If fromEmail is provided and requires Send As/On Behalf permissions:
      // from: { emailAddress: { name: 'Sender Name', address: fromEmail } } // Requires permission
    };

    // Handle inline images and attachments
    const allAttachments = [];

    if (inlineImages.length > 0) {
      for (const image of inlineImages) {
        allAttachments.push({
          '@odata.type': '#microsoft.graph.fileAttachment',
          name: image.cid,
          contentType: image.mimeType,
          contentBytes: image.data,
          contentId: image.cid,
          isInline: true,
        });
      }
    }

    if (attachments?.length > 0) {
      const regularAttachments = await Promise.all(
        attachments.map(async (file) => {
          const base64Content = file.base64;

          return {
            '@odata.type': '#microsoft.graph.fileAttachment',
            name: file.name,
            contentType: file.type || 'application/octet-stream',
            contentBytes: base64Content,
          };
        }),
      );
      allAttachments.push(...regularAttachments);
    }

    if (allAttachments.length > 0) {
      outlookMessage.attachments = allAttachments;
    }

    return outlookMessage;
  }
  private parseOutlookDraft(draftMessage: Message) {
    if (!draftMessage) return null;

    const to =
      draftMessage.toRecipients?.map((rec) => rec.emailAddress?.address || '').filter(Boolean) ||
      [];
    const subject = draftMessage.subject;

    let content = '';
    if (draftMessage.body?.content) {
      content = draftMessage.body.content;
      if (draftMessage.body.contentType?.toLowerCase() === 'text') {
        content = content.replace(/\n/g, '<br>'); // Basic text to HTML
      }
    }

    const cc =
      draftMessage.ccRecipients?.map((rec) => rec.emailAddress?.address || '').filter(Boolean) ||
      [];
    const bcc =
      draftMessage.bccRecipients?.map((rec) => rec.emailAddress?.address || '').filter(Boolean) ||
      [];

    return {
      id: draftMessage.id || '',
      fromEmail: draftMessage.from?.emailAddress?.address ?? undefined,
      threadId: draftMessage.conversationId
        ? stableId('t', draftMessage.conversationId)
        : undefined,
      inReplyTo:
        draftMessage.internetMessageHeaders?.find(
          (header) => header.name?.toLowerCase() === 'in-reply-to',
        )?.value ?? undefined,
      references:
        draftMessage.internetMessageHeaders?.find(
          (header) => header.name?.toLowerCase() === 'references',
        )?.value ?? undefined,
      to,
      cc,
      bcc,
      subject: subject ? he.decode(subject).trim() : '',
      content,
      // Only internalDate is read by clients; don't ship the whole Graph message (body twice).
      rawMessage: {
        internalDate: draftMessage.createdDateTime
          ? String(new Date(draftMessage.createdDateTime).getTime())
          : undefined,
      },
    };
  }
  private async withErrorHandler<T>(
    operation: string,
    fn: () => Promise<T> | T,
    context?: Record<string, unknown>,
  ): Promise<T> {
    try {
      return await Promise.resolve(fn());
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (error: any) {
      // Adapt error checking for Microsoft Graph errors
      const isFatal = isRefused(error);
      console.error(
        `[${isFatal ? 'FATAL_ERROR' : 'ERROR'}] [Outlook Driver] Operation: ${operation}`,
        {
          error: error.message,
          code: error.code, // Graph errors might have error.code
          statusCode: error.statusCode, // Graph errors have status codes
          context: sanitizeContext(context),
          stack: error.stack,
          isFatal,
        },
      );
      if (isFatal) await this.loginRefused();
      throw new StandardizedError(error, operation, context);
    }
  }
  private withSyncErrorHandler<T>(
    operation: string,
    fn: () => T,
    context?: Record<string, unknown>,
  ): T {
    try {
      return fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (error: any) {
      const isFatal = isRefused(error);
      console.error(`[Outlook Driver Error] Operation: ${operation}`, {
        error: error.message,
        code: error.code,
        statusCode: error.statusCode,
        context: sanitizeContext(context),
        stack: error.stack,
        isFatal,
      });
      if (isFatal) void markNeedsReconnect('microsoft', this.config.auth);
      throw new StandardizedError(error, operation, context);
    }
  }
  listHistory<T>(historyId: string): Promise<{ history: T[]; historyId: string }> {
    return Promise.resolve({ history: [], historyId });
  }
}
