import { Archive, Globe, List, PenLine, Search, Send, Tag } from 'lucide-react';
import { iconTile, signupButton } from '@/lib/row-styles';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { brand } from '@zero/server/brand';
import { m } from '@/paraglide/messages';
import type { StepProps } from './flow';
import { useState } from 'react';
import { Shell } from './shell';

const icons = {
  pen: PenLine,
  list: List,
  tag: Tag,
  search: Search,
  archive: Archive,
  globe: Globe,
  send: Send,
};

/** One switch for all AI, shown with the brand's AI and the apps people can connect. */
export function AiStep({ config, settings, state, nav, next }: StepProps) {
  // First visit starts where config says; after that, the saved setting.
  const [on, setOn] = useState(state.aiChosen ? !settings.ai.disabled : config.aiStartsOn);
  const [pending, setPending] = useState(false);
  const apps = [{ id: 'brand', name: brand.name, logo: brand.logo }, ...config.aiApps];
  return (
    <Shell
      {...nav}
      width={640}
      title={m['signup.ai.title']()}
      description={m['signup.ai.description']()}
    >
      <label className="flex items-center justify-between gap-4">
        <span className="text-[15px] font-medium">{m['signup.ai.agents']()}</span>
        <Switch checked={on} onCheckedChange={setOn} />
      </label>
      <div className="grid grid-cols-4 py-2">
        {apps.map((app) => (
          <div key={app.id} className="flex flex-col items-center gap-2">
            {app.mono ? (
              <span
                className="bg-foreground size-7"
                style={{ mask: `url(${app.logo}) center / contain no-repeat` }}
              />
            ) : (
              <img alt="" width={28} height={28} src={app.logo} />
            )}
            <span className="text-muted-foreground text-center text-xs">{app.name}</span>
          </div>
        ))}
      </div>
      <div className="grid gap-x-6 sm:grid-cols-2">
        {config.agentTools.map((row) => {
          const Icon = icons[row.icon];
          return (
            <div key={row.id} className="flex items-center gap-3 py-2">
              <span className={iconTile}>
                <Icon />
              </span>
              <span className="flex-1">
                <span className="block text-sm font-medium leading-snug">
                  {m[`signup.ai.tools.${row.id}.title`]()}
                </span>
                <span className="text-muted-foreground text-[13px] leading-snug">
                  {m[`signup.ai.tools.${row.id}.hint`]()}
                </span>
              </span>
            </div>
          );
        })}
      </div>
      <p className="text-muted-foreground text-center text-[13px] leading-snug">
        {m['signup.ai.offNote']()}
      </p>
      <Button
        type="button"
        className={signupButton}
        disabled={pending}
        onClick={async () => {
          setPending(true);
          await next({ aiChosen: true }, { ai: { ...settings.ai, disabled: !on } }).finally(() =>
            setPending(false),
          );
        }}
      >
        {m['signup.continue']()}
      </Button>
    </Shell>
  );
}
