// app/providers.tsx

import posthog, { type CaptureResult, type Properties } from 'posthog-js';
import { PostHogProvider as PHProvider } from 'posthog-js/react';
import { privateAddress } from '@zero/server/private-address';
import { useSession } from '@/lib/auth-client';
import { useEffect } from 'react';

/** Every address field ($current_url, $pathname, $referrer, their $initial_ forms, a clicked link's
 * attr__href), hidden by the one rule. */
const ADDRESS_KEY = /url|pathname|referrer|href/i;
const IS_ADDRESS = /^(https?:|\/)/;
const hideIn = (properties?: Properties) => {
  if (!properties) return;
  for (const [key, value] of Object.entries(properties))
    if (ADDRESS_KEY.test(key) && typeof value === 'string' && IS_ADDRESS.test(value))
      properties[key] = privateAddress(value);
};
/** Autocapture also writes a clicked link into $elements_chain as href="…" and attr__href="…". */
const HREF_IN_CHAIN = /href="((?:[^"\\]|\\.)*)"/g;
export const hideAddresses = (event: CaptureResult | null) => {
  if (!event) return event;
  [event.properties, event.$set, event.$set_once, ...(event.properties.$elements ?? [])].forEach(
    hideIn,
  );
  const chain = event.properties.$elements_chain;
  if (typeof chain === 'string')
    event.properties.$elements_chain = chain.replace(HREF_IN_CHAIN, (whole, href: string) =>
      IS_ADDRESS.test(href) ? whole.replace(href, privateAddress(href)) : whole,
    );
  return event;
};

/** Off whatever the PostHog project says: recordings would hold people's email and secret links,
 * and these carry addresses nested deeper than hideAddresses looks. A click keeps no text or
 * attributes (a row's sender, subject, a title of addresses); its href is still hidden above. */
export const posthogOptions = {
  api_host: import.meta.env.VITE_PUBLIC_POSTHOG_HOST,
  capture_pageview: true,
  before_send: hideAddresses,
  disable_session_recording: true,
  capture_performance: false,
  capture_heatmaps: false,
  capture_exceptions: false,
  mask_all_text: true,
  mask_all_element_attributes: true,
};

export function PostHogProvider({ children }: { children: React.ReactNode }) {
  const { data: session } = useSession();

  useEffect(() => {
    if (!import.meta.env.VITE_PUBLIC_POSTHOG_KEY) return;
    try {
      posthog.init(import.meta.env.VITE_PUBLIC_POSTHOG_KEY as string, posthogOptions);
    } catch (error) {
      console.error('Error initializing PostHog:', error);
    }
  }, []);

  useEffect(() => {
    if (session?.user) {
      posthog.identify(session.user.id, {
        email: session.user.email,
        name: session.user.name,
      });
    }
  }, [session]);

  return <PHProvider client={posthog}>{children}</PHProvider>;
}
