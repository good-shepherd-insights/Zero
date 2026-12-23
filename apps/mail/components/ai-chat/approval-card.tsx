import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { waitsToSend, type Approval, type ToolCall } from './chat-parts';
import { Check, Inbox, Loader2, Send, X } from 'lucide-react';
import { useTRPC } from '@/providers/query-provider';
import { createContext, useContext } from 'react';
import { formatDateTime } from '@/lib/timezones';
import { defaultPageSize } from '@/lib/utils';
import { Card, Rows } from './tool-results';
import { ToolStatusLine } from './thinking';
import { Tools } from '../../types/tools';
import { m } from '@/paraglide/messages';
import { Archive } from '../icons/icons';
import { Button } from '../ui/button';
import { toast } from 'sonner';
import { z } from 'zod';

/** The chat's answer to an approval request: useAgentChat's addToolApprovalResponse. */
export const ToolApproval = createContext<(response: { id: string; approved: boolean }) => void>(
  () => {},
);

/** A call that waits for the user's approval, and where it went after: see the Chat-Approve frame. */
export function ApprovalCard({ call, approval }: { call: ToolCall; approval: Approval }) {
  switch (call.toolName) {
    case Tools.SendEmail:
      return <SendApproval call={call} approval={approval} />;
    case Tools.BulkArchive:
      return <ArchiveApproval call={call} approval={approval} />;
    case Tools.SearchOtherMailbox:
      return <OtherMailboxApproval call={call} approval={approval} />;
    default:
      // The server offers the chat no approval tool without a card (lib/chat.json).
      return <ToolStatusLine call={call} />;
  }
}

const recipients = z.array(z.object({ email: z.string(), name: z.string().optional() })).optional();
const sendInput = z.object({
  to: recipients,
  cc: recipients,
  bcc: recipients,
  subject: z.string().optional(),
  message: z.string().optional(),
});

/** Name, then the whole address, never cut (the Chat-Approve frame's To row). */
const people = (list: z.infer<typeof recipients>) =>
  list?.length
    ? list.map((person, index) => (
        <span key={person.email}>
          {index > 0 && ', '}
          {person.name ? (
            <>
              {`${person.name} `}
              <span className="text-neutral-subtle select-all">{`<${person.email}>`}</span>
            </>
          ) : (
            <span className="select-all">{person.email}</span>
          )}
        </span>
      ))
    : null;

function SendApproval({ call, approval }: { call: ToolCall; approval: Approval }) {
  const input = sendInput.safeParse(call.args).data ?? {};
  return (
    <Card>
      <Title icon={<Send className="size-3.5 shrink-0" />}>
        {approval.state === 'waiting' ? m['chat.approval.sendTitle']() : m['chat.approval.email']()}
      </Title>
      <Rows
        rows={[
          [m['chat.rows.to'](), people(input.to)],
          [m['chat.rows.cc'](), people(input.cc)],
          [m['chat.rows.bcc'](), people(input.bcc)],
          [m['chat.rows.subject'](), input.subject],
        ]}
      />
      {input.message && (
        <p className="text-copy text-neutral-subtle mx-3 mt-2 line-clamp-3 whitespace-pre-wrap">
          {input.message.trim()}
        </p>
      )}
      <Outcome
        approval={approval}
        running={m['chat.approval.sending']()}
        done={waitsToSend(call) ? m['sending.waiting']() : m['chat.approval.sent']()}
        denied={m['chat.approval.sendDenied']()}
        failed={m['chat.approval.sendFailed']()}
      />
    </Card>
  );
}

const archiveInput = z.object({ threadIds: z.array(z.string()) });
const SUBJECTS_SHOWN = 3;

function ArchiveApproval({ call, approval }: { call: ToolCall; approval: Approval }) {
  const ids = archiveInput.safeParse(call.args).data?.threadIds ?? [];
  // One call for the first page of them; the rest are counted, not guessed at.
  const shownIds = ids.slice(0, defaultPageSize);
  const trpc = useTRPC();
  const { data } = useQuery(
    trpc.mail.threadSummaries.queryOptions({ ids: shownIds }, { enabled: shownIds.length > 0 }),
  );
  const latest = (data ?? []).flatMap((summary) => (summary ? [summary.latest] : []));

  const senders = [...new Set(latest.map((mail) => mail.sender.name || mail.sender.email))];
  const dates = latest.map((mail) => new Date(mail.receivedOn).getTime()).sort((a, b) => a - b);
  const [from, to] = [dates[0], dates.at(-1)].map(
    (time) => time && formatDateTime(time, { month: 'short', day: 'numeric' }),
  );
  const subjects = latest.map((mail) => mail.subject).filter(Boolean);

  return (
    <Card>
      <Title icon={<Archive className="fill-iconLight dark:fill-iconDark size-3.5 shrink-0" />}>
        {approval.state === 'waiting'
          ? m['chat.approval.archiveTitle']({ count: ids.length })
          : m['chat.approval.emails']({ count: ids.length })}
      </Title>
      <Rows
        rows={[
          [
            m['chat.rows.from'](),
            senders.length > 1
              ? m['chat.approval.senders']({ first: senders[0]!, count: senders.length - 1 })
              : senders[0],
          ],
          [
            m['chat.rows.dates'](),
            from && (from === to ? from : m['chat.approval.dateRange']({ from, to: to! })),
          ],
        ]}
      />
      {subjects.length > 0 && (
        <p className="text-copy text-neutral-subtle mx-3 mt-2 line-clamp-3">
          {subjects.length > SUBJECTS_SHOWN
            ? m['chat.approval.subjects']({
                subjects: subjects.slice(0, SUBJECTS_SHOWN).join(', '),
                count: subjects.length - SUBJECTS_SHOWN,
              })
            : subjects.join(', ')}
          {ids.length > shownIds.length &&
            ` ${m['chat.approval.notShown']({ count: ids.length - shownIds.length })}`}
        </p>
      )}
      <Outcome
        approval={approval}
        running={m['chat.approval.archiving']()}
        done={m['chat.approval.archived']()}
        denied={m['chat.approval.archiveDenied']()}
        failed={m['chat.approval.archiveFailed']()}
      />
    </Card>
  );
}

const otherInput = z.object({ mailbox: z.string(), query: z.string() });

/** Searching another of the holder's inboxes: once, or always from now on (AIShare-Inboxes frame). */
function OtherMailboxApproval({ call, approval }: { call: ToolCall; approval: Approval }) {
  const input = otherInput.safeParse(call.args).data;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: inboxes } = useQuery(trpc.ai.otherMailboxAccess.queryOptions());
  const target = inboxes?.find((inbox) => inbox.email === input?.mailbox);
  const { mutateAsync: setAccess } = useMutation(
    trpc.ai.setOtherMailboxAccess.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(trpc.ai.otherMailboxAccess.queryFilter()),
    }),
  );
  return (
    <Card>
      <Title icon={<Inbox className="size-3.5 shrink-0" />}>
        {approval.state === 'waiting'
          ? m['chat.approval.otherMailboxTitle']()
          : m['chat.approval.otherMailbox']()}
      </Title>
      <Rows
        rows={[
          [m['chat.rows.inbox'](), input?.mailbox],
          [m['chat.rows.lookingFor'](), input?.query],
        ]}
      />
      <Outcome
        approval={approval}
        approve={m['chat.approval.allowOnce']()}
        always={target && (() => setAccess({ connectionId: target.id, always: true }))}
        running={m['chat.approval.searching']()}
        done={
          target?.always ? m['chat.approval.allowedAlways']() : m['chat.approval.allowedOnce']()
        }
        denied={m['chat.approval.searchDenied']()}
        failed={m['chat.approval.searchFailed']()}
      />
    </Card>
  );
}

function Title({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <p className="text-copy text-neutral flex items-center gap-2 px-3 pb-1 pt-2.5 font-medium">
      {icon}
      {children}
    </p>
  );
}

/** Deny and Approve (and Always allow, when given) while it waits; after, one line saying what happened. */
function Outcome({
  approval,
  approve = m['chat.approval.approve'](),
  always,
  ...lines
}: {
  approval: Approval;
  approve?: string;
  always?: () => Promise<unknown>;
} & Record<Exclude<Approval['state'], 'waiting'>, string>) {
  const respond = useContext(ToolApproval);
  if (approval.state === 'waiting')
    return (
      <div className="flex justify-end gap-1.5 px-2 py-2">
        <Button
          variant={null}
          size={null}
          className="text-neutral-subtle hover:bg-surface-subtle h-7 px-3"
          onClick={() => respond({ id: approval.id, approved: false })}
        >
          {m['chat.approval.deny']()}
        </Button>
        {always && (
          <Button
            variant={null}
            size={null}
            className="border-neutral-subtle text-neutral h-7 border px-3"
            onClick={() =>
              always().then(
                () => respond({ id: approval.id, approved: true }),
                () => toast.error(m['chat.approval.alwaysFailed']()),
              )
            }
          >
            {m['chat.approval.alwaysAllow']()}
          </Button>
        )}
        <Button
          variant={null}
          size={null}
          className="bg-primary text-primary-foreground h-7 px-3"
          onClick={() => respond({ id: approval.id, approved: true })}
        >
          {approve}
        </Button>
      </div>
    );
  const Icon = { running: Loader2, done: Check, denied: X, failed: X }[approval.state];
  return (
    <p className="text-copy-sm text-neutral-subtle flex items-center gap-1.5 px-3 pb-2.5 pt-2">
      <Icon className={approval.state === 'running' ? 'size-3.5 animate-spin' : 'size-3.5'} />
      {lines[approval.state]}
    </p>
  );
}
