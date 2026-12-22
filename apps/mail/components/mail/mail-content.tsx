import {
  emailContentQueryOptions,
  resolveEmailContentTheme,
  shouldLoadEmailImages,
} from '@/lib/email-content-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { markThreadBodyPainted, markThreadContentCache } from '@/lib/perf';
import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { cleanHtml, fixNonReadableColors } from '@/lib/email-utils';
import { useSettings, useTrustSender } from '@/hooks/use-settings';
import { useTRPC } from '@/providers/query-provider';
import { m } from '@/paraglide/messages';
import { useTheme } from 'next-themes';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

interface MailContentProps {
  id: string;
  html: string;
  senderEmail: string;
  /** Used only for thread-open perf instrumentation. */
  threadId?: string;
}

export function MailContent({ id, html, senderEmail, threadId }: MailContentProps) {
  const { data } = useSettings();
  const queryClient = useQueryClient();
  const isTrustedSender = useMemo(
    () => shouldLoadEmailImages(data?.settings, senderEmail),
    [data?.settings, senderEmail],
  );
  const [cspViolation, setCspViolation] = useState(false);
  const [temporaryImagesEnabled, setTemporaryImagesEnabled] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const shadowRootRef = useRef<ShadowRoot | null>(null);
  const { resolvedTheme } = useTheme();
  const trpc = useTRPC();

  const { mutate: trustSender } = useTrustSender();

  const { mutateAsync: processEmailContent } = useMutation(
    trpc.mail.processEmailContent.mutationOptions(),
  );

  const contentQueryOptions = emailContentQueryOptions({
    messageId: id,
    html,
    shouldLoadImages: isTrustedSender || temporaryImagesEnabled,
    theme: resolveEmailContentTheme(resolvedTheme),
    process: processEmailContent,
  });

  // Record (once, at mount) whether the list-row prefetch already warmed this body.
  const [initialContentCacheHit] = useState(
    () => queryClient.getQueryData(contentQueryOptions.queryKey) !== undefined,
  );
  useEffect(() => {
    markThreadContentCache(threadId, initialContentCacheHit);
  }, [threadId, initialContentCacheHit]);

  const { data: processedData } = useQuery(contentQueryOptions);

  useEffect(() => {
    if (processedData) {
      if (processedData.hasBlockedImages) {
        setCspViolation(true);
      }
    }
  }, [processedData]);

  useEffect(() => {
    if (!hostRef.current || shadowRootRef.current) return;

    shadowRootRef.current = hostRef.current.attachShadow({ mode: 'open' });
  }, []);

  useEffect(() => {
    if (!shadowRootRef.current || !processedData) return;

    // The server already sanitized it; this second pass keeps one server mistake from running code.
    // An empty body stays blank (cleanHtml would show the print page's "no content" line).
    shadowRootRef.current.innerHTML = processedData.html ? cleanHtml(processedData.html) : '';
    markThreadBodyPainted(threadId);
  }, [processedData, threadId]);

  useEffect(() => {
    if (!shadowRootRef.current) return;

    const root = shadowRootRef.current;

    const applyFix: () => void = () => {
      const topLevelEls = Array.from(root.children) as HTMLElement[];
      topLevelEls.forEach((el) => {
        try {
          fixNonReadableColors(el);
        } catch (err) {
          console.error('Failed to fix colors in email content:', err);
        }
      });
    };

    requestAnimationFrame(applyFix);
  }, [processedData, resolvedTheme]);

  useEffect(() => {
    if (isTrustedSender || temporaryImagesEnabled) {
      setCspViolation(false);
    }
  }, [isTrustedSender, temporaryImagesEnabled]);

  const handleImageError = useCallback(
    (e: Event) => {
      const target = e.target as HTMLImageElement;
      if (target.tagName === 'IMG') {
        if (!(isTrustedSender || temporaryImagesEnabled)) {
          setCspViolation(true);
        }
        target.style.display = 'none';
      }
    },
    [isTrustedSender, temporaryImagesEnabled],
  );

  useEffect(() => {
    if (!shadowRootRef.current) return;

    shadowRootRef.current.addEventListener('error', handleImageError, true);

    const handleClick = (e: Event) => {
      const target = e.target as HTMLElement;
      if (target.tagName === 'A') {
        e.preventDefault();
        const href = target.getAttribute('href');
        if (href && (href.startsWith('http://') || href.startsWith('https://'))) {
          window.open(href, '_blank', 'noopener,noreferrer');
        } else if (href && href.startsWith('mailto:')) {
          window.location.href = href;
        }
      }
    };

    shadowRootRef.current.addEventListener('click', handleClick);

    return () => {
      shadowRootRef.current?.removeEventListener('error', handleImageError, true);
      shadowRootRef.current?.removeEventListener('click', handleClick);
    };
  }, [handleImageError, processedData]);

  return (
    <>
      {cspViolation && !isTrustedSender && !data?.settings?.externalImages && (
        <div className="bg-warning/20 text-warning flex items-center justify-start px-2 py-1 text-sm">
          <p>{m['common.actions.hiddenImagesWarning']()}</p>
          <button
            onClick={() => setTemporaryImagesEnabled(!temporaryImagesEnabled)}
            className="ml-2 cursor-pointer underline"
          >
            {temporaryImagesEnabled
              ? m['common.actions.disableImages']()
              : m['common.actions.showImages']()}
          </button>
          <button
            onClick={() =>
              trustSender(
                { email: senderEmail },
                { onError: () => toast.error(m['common.mail.trustFailed']()) },
              )
            }
            className="ml-2 cursor-pointer underline"
          >
            {m['common.actions.trustSender']()}
          </button>
        </div>
      )}
      {/* contain: paint keeps the email's fixed or absolute boxes inside its own area, so it can't
          cover the app. It sits outside the shadow root, where the email's CSS (:host) can't undo it. */}
      <div className="[contain:paint]">
        <div
          ref={hostRef}
          className={cn('mail-content no-scrollbar w-full flex-1 overflow-scroll px-4')}
        />
      </div>
    </>
  );
}
