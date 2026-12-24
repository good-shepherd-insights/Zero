import { useActiveConnection, useConnections } from '@/hooks/use-connections';
import { keepPage, offerAgain, sendWithUndo } from '@/lib/undo-send';
import { useTRPC, useTRPCClient } from '@/providers/query-provider';
import { composerAddress } from '@/hooks/use-composer-address';
import { useSwitchMailbox } from '@/hooks/use-switch-mailbox';
import type { AppRouter, ParamsOf } from '@zero/server/trpc';
import { useEmailAliases } from '@/hooks/use-email-aliases';
import { errorText, isRefusal } from '@/lib/error-text';
import { useHeldSends } from '@/hooks/use-held-sends';
import type { inferRouterInputs } from '@trpc/server';
import { useMutation } from '@tanstack/react-query';
import { useSettings } from '@/hooks/use-settings';
import { isTRPCClientError } from '@trpc/client';
import { tabMailbox } from '@/lib/tab-mailbox';
import { serializeFiles } from '@/lib/schemas';
import { mailboxOf } from '@/lib/send-from';
import { goesOut } from '@/lib/send-times';
import { useNavigate } from 'react-router';
import { m } from '@/paraglide/messages';
import outbox from '@zero/server/outbox';
import { flushSync } from 'react-dom';
import { useQueryStates } from 'nuqs';

type Email = Omit<inferRouterInputs<AppRouter>['mail']['send'], 'attachments'> & {
  attachments: File[];
};

/** Its From is no address of a mailbox shown here, as when that mailbox was just removed. */
const fromIsGone = new Error('addressNotFound');

/** Why the server didn't take an email; without an answer from it, that is not known. */
export const sendErrorText = (error: unknown) => {
  if (error === fromIsGone) return m['errors.addressNotFound']();
  return isTRPCClientError(error) && !error.data
    ? m['outbox.noAnswer']()
    : errorText(error, m['common.composer.sendFailed']());
};

/** Who has an email that reached only some, and the draft that holds it for the others. */
const partlySent = (error: unknown) => {
  const params = isTRPCClientError<AppRouter>(error) ? error.data?.params : undefined;
  return params && 'reached' in params ? (params as ParamsOf<'partly'>) : undefined;
};

/**
 * The presses of Send the server has not taken or refused, by the whole email, files included. The
 * same email sent again, also after it was opened again, is the same press: it goes out once.
 */
const unanswered = new Map<string, { sendId: string; draftId?: string }>();

interface Composer {
  /**
   * Opens it again as it was written, in the draft it is kept as. `moved`: its mailbox could not be
   * opened, and the one shown has neither that draft nor the conversation. `reached` have it already.
   */
  reopen: (draftId: string | null | undefined, moved: boolean, reached: string[]) => void;
  onSent: () => void;
  isOpen: () => boolean;
  /** Saves the email as it was sent, in its draft. Returns the draft it is in. */
  keep: () => Promise<string | null | undefined>;
}

/**
 * Opens an email again wherever the person is by now, in the mailbox it was written in. A reply
 * opens in its conversation, as the page it was written on shows; a new email on any mail page.
 */
export function useReopen() {
  const navigate = useNavigate();
  const switchMailbox = useSwitchMailbox();
  const { connections } = useTRPCClient();
  const [, setComposer] = useQueryStates(composerAddress);
  // What is being written here goes, and saves, before anything else happens: still here, it would
  // take the draft of the email that opens for its own.
  const close = () => flushSync(() => void setComposer(null));
  return async (
    written: { mailbox: string | null; page: string; answers: boolean },
    open: (moved: boolean) => void,
  ) => {
    const { mailbox } = written;
    let moved = mailbox !== tabMailbox();
    if (moved && mailbox) {
      // Asked now: it may have been removed since. If that can't be told, the switch is tried.
      const own = await connections.list.query().catch(() => undefined);
      if (!own || own.connections.some(({ id }) => id === mailbox)) {
        // It saves in its own mailbox, and the conversation open here is not in the other one.
        close();
        await navigate('/mail/inbox');
        moved = !(await switchMailbox(mailbox));
      }
    }
    const answers = written.answers && !moved;
    const { pathname } = window.location;
    if (answers ? pathname !== written.page : !pathname.startsWith('/mail/'))
      await navigate(answers ? written.page : '/mail/inbox');
    close();
    open(moved);
  };
}

/**
 * Sends what a composer holds. Resolves once the server has the email, so the composer can stay
 * open until then; where the mailbox can't hold mail, this page keeps it for the undo time.
 */
export function useSendEmail() {
  const trpc = useTRPC();
  const { mutateAsync } = useMutation(trpc.mail.send.mutationOptions());
  const { data: connections } = useConnections();
  const { data: active } = useActiveConnection();
  const { data: aliases } = useEmailAliases();
  const { data: settings } = useSettings();
  const { follow, refresh } = useHeldSends();
  const reopenOnPage = useReopen();
  const { drafts } = useTRPCClient();

  return async (written: Email, { onSent, isOpen, ...composer }: Composer) => {
    // Named here, so it goes out from the address shown whatever mailbox opens meanwhile.
    const connectionId = mailboxOf(written.fromEmail ?? '', {
      connections: connections?.connections,
      aliases,
      open: active ?? undefined,
      reply: !!(written.replyToMessageId ?? written.threadId),
    });
    const from = {
      mailbox: tabMailbox(),
      page: window.location.pathname,
      answers: !!written.replyToMessageId,
    };
    const reopen = (draftId?: string | null, reached: string[] = []) =>
      reopenOnPage(from, (moved) => composer.reopen(draftId, moved, reached));
    // Refused with its composer gone: nothing else saves what was written last.
    const keep = async () => {
      const draftId = await composer.keep().catch(() => undefined);
      refresh();
      return draftId;
    };
    // Its composer says why it isn't sent. Closed meanwhile, the email is offered again here.
    const notSent = async (error: unknown) => {
      if (!isOpen()) {
        const settle = keepPage();
        const kept = await keep();
        offerAgain(sendErrorText(error), () => void reopen(kept), { settle });
      }
      throw error;
    };
    if (!connectionId) return notSent(fromIsGone);
    const attachments = await serializeFiles(written.attachments).catch(notSent);
    const email = { ...written, attachments, connectionId };
    const mailbox =
      connections?.connections.find((each) => each.id === email.connectionId) ?? active;
    const later = !!email.scheduledAt;
    if (!mailbox?.capabilities?.holds.includes(later ? 'later' : 'undo')) {
      let partly: ReturnType<typeof partlySent>;
      let kept: string | null | undefined;
      return sendWithUndo({
        send: () =>
          mutateAsync(email).catch(async (error: unknown) => {
            partly = partlySent(error);
            if (partly) refresh();
            else kept = await keep();
            throw error;
          }),
        reopen: () => void reopen(partly?.draftId ?? kept ?? undefined, partly?.reached),
        onSent,
        sentText: email.scheduledAt && goesOut(email.scheduledAt),
        undoSeconds: settings?.settings.undoSeconds ?? outbox.defaultUndoSeconds,
      });
    }

    // Without its draft: it may have been saved as another one meanwhile.
    const same = JSON.stringify({ ...email, draftId: undefined });
    const press = unanswered.get(same) ?? { sendId: crypto.randomUUID(), draftId: email.draftId };
    unanswered.set(same, press);
    const { held } = await mutateAsync({
      ...email,
      undo: !later,
      sendId: press.sendId,
    }).catch((error: unknown) => {
      if (isRefusal(error)) unanswered.delete(same);
      return notSent(error);
    });
    unanswered.delete(same);
    // Saved while the first try's answer was missing: this email, unless the server took it only
    // now. Then it holds the draft, and refuses.
    if (email.draftId && email.draftId !== press.draftId)
      void drafts.delete
        .mutate({ id: email.draftId }, { context: { mailbox: from.mailbox } })
        .catch(console.error)
        .finally(refresh);
    if (held && 'id' in held)
      void follow({ ...held, connectionId: mailbox.id }, { later, reopen, onSent });
  };
}
