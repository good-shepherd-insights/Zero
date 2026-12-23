import { describe, expect, it, vi } from 'vitest';
import type { CaptureResult } from 'posthog-js';

vi.mock('@/lib/auth-client', () => ({ useSession: () => ({}) }));
const { hideAddresses, posthogOptions } = await import('./posthog-provider');

describe('hideAddresses', () => {
  it('hides a secret in the page address and in a clicked link', () => {
    const invite = '/invite/QwErTyUiOpAsDfGhJkLzXcVbNmQwErTy';
    const event = {
      event: '$autocapture',
      properties: {
        $current_url: `https://mail.test${invite}?a=1`,
        $initial_referrer: '$direct',
        $elements: [{ tag_name: 'a', attr__href: invite }],
        $elements_chain: `a:attr__href="${invite}"href="${invite}"nth-child="1";div:nth-child="2"`,
      },
      $set: { $pathname: invite },
    } as unknown as CaptureResult;
    const sent = JSON.stringify(hideAddresses(event));
    expect(sent).not.toContain('QwErTy');
    expect(sent).toContain('https://mail.test/invite/:value');
    expect(sent).toContain('$direct');
    expect(event.properties.$elements_chain).toBe(
      'a:attr__href="/invite/:value"href="/invite/:value"nth-child="1";div:nth-child="2"',
    );
  });

  it('starts PostHog with recordings, nested-address captures and click text off', () => {
    expect(posthogOptions).toMatchObject({
      before_send: hideAddresses,
      disable_session_recording: true,
      capture_performance: false,
      capture_heatmaps: false,
      capture_exceptions: false,
      mask_all_text: true,
      mask_all_element_attributes: true,
    });
  });
});
