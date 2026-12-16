import { Check, Mail, Megaphone } from 'lucide-react';
import { useTRPC } from '@/providers/query-provider';
import { useQuery } from '@tanstack/react-query';
import { emailProviders } from '@/lib/constants';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { cn } from '@/lib/utils';
import { useState } from 'react';

const number = new Intl.NumberFormat('en-US');
const priceOf = ({ amount, currency }: { amount: number; currency: string }) =>
  amount === 0
    ? 'Free'
    : `${new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount)} a month`;

/**
 * Signup step "What kind of email will you send?". Cards come from the server's mail type list,
 * with each plan's price and limits.
 */
export function MailTypeStep({ onContinue }: { onContinue: () => void }) {
  const trpc = useTRPC();
  const { data: types } = useQuery(trpc.mailTypes.list.queryOptions());
  const { data: options } = useQuery(trpc.connections.cloudflare.options.queryOptions());
  const [picked, setPicked] = useState<string[] | null>(null);
  const [source, setSource] = useState<'domain' | 'mailbox'>('domain');
  if (!types) return null;

  // The free type is preselected and enough on its own.
  const chosen = picked ?? types.filter((type) => type.plan.price.amount === 0).map((t) => t.id);
  const toggle = (id: string) =>
    setPicked(chosen.includes(id) ? chosen.filter((p) => p !== id) : [...chosen, id]);
  const paid = types.filter((type) => chosen.includes(type.id) && type.plan.price.amount > 0);
  const free = types.filter((type) => chosen.includes(type.id) && type.plan.price.amount === 0);
  const separate = types.filter(
    (type) => chosen.includes(type.id) && type.domainPolicy === 'separate',
  );
  const mailboxes = emailProviders.filter((p) => options?.oauthProviders.includes(p.providerId));

  return (
    <div className="mt-2 flex flex-col gap-5 text-[13px]">
      <div className="grid gap-3 sm:grid-cols-2">
        {types.map((type) => {
          const on = chosen.includes(type.id);
          const facts = [
            [
              'Sending',
              `${number.format(type.plan.daily)} a day, ${number.format(type.plan.monthly)} a month`,
            ],
            ['Counts', type.countsReceived ? 'Sent and received mail' : 'Sent mail only'],
            [
              'Sends from',
              type.domainPolicy === 'same'
                ? 'Your business address'
                : 'A second domain, or Gmail or Outlook',
            ],
            type.notFor ? ['Not for', type.notFor] : null,
            type.unsubscribeLink ? ['Every email', 'Unsubscribe link, added for you'] : null,
          ].filter((fact): fact is string[] => !!fact);
          return (
            <button
              key={type.id}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(type.id)}
              className={cn(
                'flex flex-col gap-3.5 rounded-xl border p-4 text-left',
                on ? 'border-[#006FFE] bg-[#006FFE]/[0.06]' : 'bg-muted/40',
              )}
            >
              <span className="flex w-full items-center justify-between">
                <span className="flex items-center gap-2.5">
                  <span
                    aria-hidden
                    className="bg-muted flex size-8 items-center justify-center rounded-lg"
                  >
                    {type.domainPolicy === 'same' ? (
                      <Mail className="size-4" />
                    ) : (
                      <Megaphone className="size-4" />
                    )}
                  </span>
                  <span className="text-[15px] font-semibold">{type.label}</span>
                  <span className="bg-muted rounded-md px-1.5 py-0.5 text-[11px]">
                    {priceOf(type.plan.price)}
                  </span>
                </span>
                <span
                  aria-hidden
                  className={cn(
                    'flex size-[18px] items-center justify-center rounded-full',
                    on ? 'bg-[#006FFE] text-white' : 'border-muted-foreground/60 border-[1.5px]',
                  )}
                >
                  {on && <Check className="size-2.5" strokeWidth={3.5} />}
                </span>
              </span>
              <span className="text-muted-foreground min-h-[38px] leading-[19px]">
                {type.blurb}
              </span>
              <span className="flex w-full flex-col gap-2 border-t pt-3">
                <span className="flex items-center justify-between">
                  <span className="text-muted-foreground">Inbox delivery</span>
                  <span className="flex items-center gap-2">
                    <span
                      role="img"
                      aria-label={`Inbox delivery: ${type.delivery.label}, ${type.delivery.tier} of 5`}
                      className="flex gap-[3px]"
                    >
                      {[1, 2, 3, 4, 5].map((i) => (
                        <span
                          key={i}
                          className={cn(
                            'h-1.5 w-3 rounded-sm',
                            i <= type.delivery.tier ? 'bg-[#006FFE]' : 'bg-muted-foreground/30',
                          )}
                        />
                      ))}
                    </span>
                    <span className="min-w-8 text-right">{type.delivery.label}</span>
                  </span>
                </span>
                {facts.map(([k, v]) => (
                  <span key={k} className="flex justify-between gap-3">
                    <span className="text-muted-foreground">{k}</span>
                    <span className="text-right">{v}</span>
                  </span>
                ))}
              </span>
            </button>
          );
        })}
      </div>

      {separate.length > 0 && (
        <div className="bg-muted/40 flex flex-col gap-3 rounded-xl border p-4">
          <div className="flex flex-col gap-1">
            <span className="text-sm font-semibold">How will outreach send?</span>
            <span className="text-muted-foreground leading-[19px]">
              Either way it stays apart from your business domain, so spam reports on outreach can't
              reach your customer mail.
            </span>
          </div>
          <div
            role="radiogroup"
            aria-label="Outreach sends from"
            className="grid gap-2 sm:grid-cols-2"
          >
            {(
              [
                ['domain', 'A second domain', 'Like get[yourbusiness].com'],
                ['mailbox', 'My Gmail or Outlook', 'Sends from the mailbox you have'],
              ] as const
            )
              .filter(([id]) => id === 'domain' || mailboxes.length > 0)
              .map(([id, name, hint]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={source === id}
                  onClick={() => setSource(id)}
                  className={cn(
                    'flex flex-col gap-0.5 rounded-lg border px-3 py-2.5 text-left',
                    source === id && 'border-[#006FFE]',
                  )}
                >
                  <span>{name}</span>
                  <span className="text-muted-foreground text-xs">{hint}</span>
                </button>
              ))}
          </div>
          {source === 'domain' || mailboxes.length === 0 ? (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="mail-type-domain" className="text-muted-foreground text-xs">
                Outreach domain
              </label>
              <Input id="mail-type-domain" placeholder="getyourbusiness.com" disabled />
              <span className="text-muted-foreground text-xs">
                We connect it right after your business domain, with the same guided setup.
              </span>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex gap-2">
                {mailboxes.map((p) => (
                  <Button
                    key={p.providerId}
                    type="button"
                    variant="outline"
                    disabled
                    className="flex-1"
                  >
                    Connect {p.name}
                  </Button>
                ))}
              </div>
              <span className="text-xs leading-[17px] text-[#B8862B] dark:text-[#d9b36a]">
                Mail we read from it counts toward your {number.format(separate[0]!.plan.monthly)}{' '}
                too, starting with the last 7 days we bring in when you connect. A busy inbox can
                use most of the month.
              </span>
            </div>
          )}
          <span className="text-muted-foreground text-xs">
            {separate.map((type) => type.label).join(' and ')} isn't available to add yet. You can
            carry on with the rest now.
          </span>
        </div>
      )}

      <p className="text-muted-foreground bg-muted/40 m-0 rounded-lg px-3.5 py-3 leading-[19px]">
        Not sure? Ask one question: if a customer unsubscribed from all your marketing, would they
        still need this email? If yes, it's business email.
      </p>

      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground">
          {paid.length
            ? `${paid.map((t) => `${t.plan.name} adds ${priceOf(t.plan.price)}`).join('. ')}.${free.map((t) => ` ${t.label} stays free.`).join('')}`
            : `You can add ${
                types
                  .filter((t) => !chosen.includes(t.id))
                  .map((t) => t.label.toLowerCase())
                  .join(' or ') || 'more'
              } later in Settings.`}
        </span>
        <Button type="button" disabled={!chosen.length} onClick={onContinue}>
          {chosen.length ? 'Continue' : 'Pick at least one'}
        </Button>
      </div>
    </div>
  );
}
