import { useSaveSettings, useSettings } from '@/hooks/use-settings';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ADD_MAILBOX_PATH, INBOX_PATH } from '@/lib/constants';
import { LoadFailed } from '@/components/ui/load-failed';
import type { UserSettings } from '@zero/server/schemas';
import type { inferRouterOutputs } from '@trpc/server';
import { useTRPC } from '@/providers/query-provider';
import type { AppRouter } from '@zero/server/trpc';
import { loadFailure } from '@/lib/load-failure';
import { useSession } from '@/lib/auth-client';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { Navigate } from 'react-router';
import { STEPS } from './steps';
import { toast } from 'sonner';

export type OnboardingState = NonNullable<UserSettings['onboarding']>;
type OnboardingConfig = inferRouterOutputs<AppRouter>['onboarding']['config'];

/** What a step's when() and component can read. */
type Ctx = {
  state: OnboardingState;
  config: OnboardingConfig;
  settings: UserSettings;
  mailTypeCount: number;
  /** Sign-in providers that bring another inbox (Gmail, Outlook) on this deployment. */
  oauthProviders: string[];
  user: { name: string; email: string };
};

export type StepProps = Ctx & {
  /** Header props for the step's Shell: back, progress and "finish later". */
  nav: { current: number; total: number; onBack?: () => void; onLater: () => void };
  /** Saves the patch and moves to the next step that applies. */
  next: (patch?: Partial<OnboardingState>, settings?: Partial<UserSettings>) => Promise<void>;
  /** Saves to the flow's state without moving. */
  save: (patch: Partial<OnboardingState>) => Promise<void>;
  /** Saves settings outside the flow's own state (AI, colour mode). */
  saveSettings: (patch: Partial<UserSettings>) => Promise<void>;
  /** Marks sign-up done (with `patch`) and opens the inbox. */
  finish: (patch?: Partial<OnboardingState>) => Promise<void>;
};

export type OnboardingStep = {
  id: string;
  /** Skips the step when false; the list order is the flow. */
  when?: (ctx: Ctx) => boolean;
  Component: React.FC<StepProps>;
};

/** The sign-up flow: one full-screen step at a time, resumed from the user's saved step. */
export function OnboardingFlow() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: session, isPending: sessionPending, error: sessionError } = useSession();
  const settingsQuery = useSettings();
  const configQuery = useQuery(trpc.onboarding.config.queryOptions());
  const mailTypesQuery = useQuery(trpc.mailTypes.list.queryOptions());
  const providersQuery = useQuery(trpc.connections.providers.queryOptions());
  const { mutateAsync: saveRemote } = useSaveSettings();
  const [settingsData, config, mailTypes, providers] = [
    settingsQuery.data,
    configQuery.data,
    mailTypesQuery.data,
    providersQuery.data,
  ];
  // Settings: the signed-in layout shows its failed load.
  const failed = loadFailure([configQuery, mailTypesQuery, providersQuery]);

  // Switched off: new accounts go where upstream sends them.
  if (config && !config.enabled) return <Navigate to={ADD_MAILBOX_PATH} replace />;
  // Signed out (an expired login): sign in again, never a Try again that can't work. A session
  // read that failed for another reason (offline) is not signed out.
  const signedOut = !sessionPending && !session && (!sessionError || sessionError.status === 401);
  if (signedOut) return <Navigate to="/login" replace />;
  if (failed)
    return (
      <div className="p-6">
        <LoadFailed error={failed.error} onRetry={failed.refetch} />
      </div>
    );
  if (!config || !settingsData || !mailTypes || !providers || !session) return null;

  const settings = settingsData.settings;
  const ctx: Ctx = {
    state: settings.onboarding ?? { step: STEPS[0]!.id },
    config,
    settings,
    mailTypeCount: mailTypes.length,
    oauthProviders: providers.filter((p) => p.connect === 'oauth').map((p) => p.id),
    user: { name: session.user.name, email: session.user.email },
  };
  const steps = STEPS.filter((step) => step.when?.(ctx) ?? true);
  const index = Math.max(
    0,
    steps.findIndex((step) => step.id === ctx.state.step),
  );
  const step = steps[index]!;

  const saveSettings = async (patch: Partial<UserSettings>) => {
    const key = trpc.settings.get.queryKey();
    const previous = queryClient.getQueryData(key);
    queryClient.setQueryData(key, { settings: { ...settings, ...patch } });
    try {
      await saveRemote(patch);
    } catch (error) {
      queryClient.setQueryData(key, previous);
      toast.error(errorText(error, m['common.settings.failedToSave']()));
      throw error;
    }
  };

  // The next step is chosen after the patch, since it can change which steps apply.
  const go = async (
    direction: 1 | -1,
    patch: Partial<OnboardingState> = {},
    extra: Partial<UserSettings> = {},
  ) => {
    const state = { ...ctx.state, ...patch };
    const after = STEPS.filter(
      (s) => s.when?.({ ...ctx, state, settings: { ...settings, ...extra } }) ?? true,
    );
    const at = after.findIndex((s) => s.id === step.id);
    const target = after[at + direction] ?? step;
    // A failed save was shown by saveSettings, and the step stays where it is.
    const saved = await saveSettings({ ...extra, onboarding: { ...state, step: target.id } }).then(
      () => true,
      () => false,
    );
    if (saved) window.scrollTo(0, 0);
  };

  const Step = step.Component;
  return (
    <Step
      key={step.id}
      {...ctx}
      nav={{
        current: index + 1,
        total: steps.length,
        onBack: index > 0 ? () => void go(-1) : undefined,
        onLater: () => window.location.assign(INBOX_PATH),
      }}
      next={(patch, extra) => go(1, patch, extra)}
      saveSettings={saveSettings}
      save={(patch) => saveSettings({ onboarding: { ...ctx.state, ...patch } })}
      finish={async (patch) => {
        await saveSettings({
          isOnboarded: true,
          onboarding: { ...ctx.state, ...patch, done: true },
        });
        window.location.assign(INBOX_PATH);
      }}
    />
  );
}
