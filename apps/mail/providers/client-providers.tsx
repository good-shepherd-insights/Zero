import { useKeyboardLayout } from '@/components/keyboard-layout-indicator';
import { LoadingProvider } from '@/components/context/loading-context';
import { NuqsAdapter } from 'nuqs/adapters/react-router/v7';
import { SidebarProvider } from '@/components/ui/sidebar';
import { PostHogProvider } from '@/lib/posthog-provider';
import { useMemo, type PropsWithChildren } from 'react';
import { useSettings } from '@/hooks/use-settings';
import { useSavedTimezone } from '@/lib/timezones';
import { Provider as JotaiProvider } from 'jotai';
import Toaster from '@/components/ui/toast';
import { MotionConfig } from 'motion/react';
import { ThemeProvider } from 'next-themes';
import { themeCss } from '@/lib/themes';

export function ClientProviders({ children }: PropsWithChildren) {
  const { data } = useSettings();
  useKeyboardLayout();

  // Set before children render, so their dates use the saved timezone ('' is Device time).
  useSavedTimezone(data?.settings.timezone || '');
  const theme = data?.settings.colorTheme || 'system';
  const colours = data?.settings.theme;
  // Neutral when nothing is saved, so no one sees the old fixed colours.
  const css = useMemo(() => themeCss(colours ?? undefined), [colours?.id, colours?.colours.join()]);

  return (
    <NuqsAdapter>
      <JotaiProvider>
        <ThemeProvider
          attribute="class"
          enableSystem
          disableTransitionOnChange
          defaultTheme={theme}
        >
          {/* The chosen theme's colours on the app's tokens; validated hex only (themeCss). */}
          <style>{css}</style>
          <SidebarProvider>
            <PostHogProvider>
              <LoadingProvider>
                <MotionConfig reducedMotion="user">
                  {children}
                  <Toaster />
                </MotionConfig>
              </LoadingProvider>
            </PostHogProvider>
          </SidebarProvider>
        </ThemeProvider>
      </JotaiProvider>
    </NuqsAdapter>
  );
}
