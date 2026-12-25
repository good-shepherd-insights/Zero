import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SignatureView } from '@/components/signatures/signature-view';
import { SignatureMenu } from '@/components/signatures/signature-menu';
import { OptedOutNote } from '@/components/outreach/opted-out-note';
import { signatureFor, signaturesOf } from '@zero/server/signature';
import { SendingNote } from '@/components/outreach/sending-note';

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ChevronDown, Forward, Reply, ReplyAll, Trash2, TriangleAlert } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';
import { Check, Command, Loader, Paperclip, Type, X as XIcon } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useActiveConnection, useConnections } from '@/hooks/use-connections';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TextEffect } from '@/components/motion-primitives/text-effect';
import { ImageCompressionSettings } from './image-compression-settings';
import { useTRPC, useTRPCClient } from '@/providers/query-provider';
import { isLikelyNoReply, type ReplyMode } from '@/lib/reply';
import { useEmailAliases } from '@/hooks/use-email-aliases';
import type { ImageQuality } from '@/lib/image-compression';
import useComposeEditor from '@/hooks/use-compose-editor';
import { CurvedArrow, Sparkles, X } from '../icons/icons';
import { compressImages } from '@/lib/image-compression';
import { gitHubEmojis } from '@tiptap/extension-emoji';
import { AnimatePresence, motion } from 'motion/react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useAiEnabled } from '@/hooks/use-ai-enabled';
import { useDraftsChanged } from '@/hooks/use-drafts';
import { useSettings } from '@/hooks/use-settings';

import { draftOpened, keepPage, offerAgain, offerDraftAgain, untilOpened } from '@/lib/undo-send';
import { useThreadById } from '@/hooks/use-threads';
import { worthADraft } from '@/lib/draft-content';
import { Link, useNavigate } from 'react-router';
import { cn, formatFileSize } from '@/lib/utils';
import { tabMailbox } from '@/lib/tab-mailbox';
import { serializeFiles } from '@/lib/schemas';
import { Input } from '@/components/ui/input';
import { EditorContent } from '@tiptap/react';
import { useForm } from 'react-hook-form';
import { m } from '@/paraglide/messages';
import { Button } from '../ui/button';
import { useQueryState } from 'nuqs';
import { Toolbar } from './toolbar';
import { toast } from 'sonner';
import { z } from 'zod';
const shortcodeRegex = /:([a-zA-Z0-9_+-]+):/g;
// Keep in sync with the FileHandler allowedMimeTypes in use-compose-editor.
const INLINE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const attachmentKeys = new WeakMap<File, string>();
let nextAttachmentKey = 0;
const getAttachmentKey = (file: File) => {
  let key = attachmentKeys.get(file);
  if (!key) {
    key = `attachment-${nextAttachmentKey++}`;
    attachmentKeys.set(file, key);
  }
  return key;
};
import { sendErrorText, useReopen } from '@/hooks/use-send-email';
import { scheduleDays } from '@/hooks/use-scheduled';
import type { AppRouter } from '@zero/server/trpc';
import { TemplateButton } from './template-button';
import { RecipientField } from './recipient-field';
import { useIsMobile } from '@/hooks/use-mobile';
import { emailProviders } from '@/lib/constants';
import { isTRPCClientError } from '@trpc/client';
import { useAutosave } from './use-autosave';
import { SendLater } from './send-later';

type ThreadContent = {
  from: string;
  to: string[];
  body: string;
  cc?: string[];
  subject: string;
}[];

interface EmailComposerProps {
  initialTo?: string[];
  initialCc?: string[];
  initialBcc?: string[];
  initialSubject?: string;
  initialMessage?: string;
  initialAttachments?: File[];
  /** Pre-selected From address (e.g. the alias the replied-to message was sent to). */
  initialFromEmail?: string;
  /** The signature chosen for this email: null for none, undefined for the mailbox's pick. */
  initialSignatureId?: string | null;
  /**
   * Recipient/subject suggestions for replies. Re-applied whenever `key` changes after mount
   * (e.g. switching Reply -> Reply all) without touching the message body.
   */
  prefill?: {
    key: string;
    to: string[];
    cc: string[];
    subject: string;
    fromEmail?: string;
  };
  replyContext?: ReplyContext;
  /** Resume this existing draft (e.g. one found in the thread) instead of creating a new one. */
  initialDraftId?: string;
  /** Saved with every draft so it's a real reply (threaded, and matchable when reopened). */
  draftThreading?: {
    threadId: string | null;
    inReplyTo?: string;
    references?: string;
    replyToMessageId?: string;
    isForward?: boolean;
  };
  /** Attachments of the original message that a forward will carry over. */
  forwardedAttachments?: { key: string; filename: string; size: number }[];
  onRemoveForwardedAttachment?: (key: string) => void;
  /** email (lowercase) -> display name, so chips show "Ann Smith" instead of the raw address. */
  displayNames?: Map<string, string>;
  onSendEmail: (data: {
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    message: string;
    attachments: File[];
    fromEmail?: string;
    draftId?: string | null;
    signatureId?: string | null;
    /** Send later (ISO time), where the mailbox can schedule. */
    scheduledAt?: string;
    /** Whether this composer is still on the page. */
    isOpen: () => boolean;
    /** Saves the email as it was sent, in its draft. Returns the draft it is in. */
    keep: () => Promise<string | null | undefined>;
  }) => Promise<void>;
  /** What is written here was first saved, as this draft. */
  onDraftCreated?: (id: string) => void;
  onClose?: () => void;
  /** Set to what closes it safely, for a close button outside of it. */
  closeRef?: { current: () => unknown };
  /** Opens what was written again. `moved`: its mailbox could not be opened. */
  onReopen: (written: Written, draftId: string | null, moved: boolean) => void;
  className?: string;
  autofocus?: boolean;
  settingsLoading?: boolean;
  editorClassName?: string;
  /** New mail: From also lists the user's other mailboxes (replies stay in their thread's). */
  otherMailboxes?: boolean;
  /** What it opens with is in no draft yet. */
  initialUnsaved?: boolean;
}

/** What a composer holds, to open it again elsewhere. */
export type Written = Omit<
  Parameters<EmailComposerProps['onSendEmail']>[0],
  'scheduledAt' | 'isOpen' | 'keep'
>;

export interface ReplyContext {
  mode: ReplyMode;
  senderName?: string;
  senderEmail?: string;
  subject?: string;
  canReplyAll: boolean;
  onModeChange: (mode: ReplyMode) => void;
}

/** Why the server refused, if it said. */
const reasonOf = (error: unknown) =>
  isTRPCClientError<AppRouter>(error) ? error.data?.reason : undefined;

const schema = z.object({
  to: z.array(z.string().email()).min(1),
  subject: z.string().min(1),
  message: z.string().min(1),
  attachments: z.array(z.any()).optional(),
  headers: z.any().optional(),
  cc: z.array(z.string().email()).optional(),
  bcc: z.array(z.string().email()).optional(),
  threadId: z.string().optional(),
  fromEmail: z.string().optional(),
});

export function EmailComposer({
  initialTo = [],
  initialCc = [],
  initialBcc = [],
  initialSubject = '',
  initialMessage = '',
  initialAttachments = [],
  initialFromEmail,
  initialSignatureId,
  prefill,
  replyContext,
  displayNames,
  initialDraftId,
  draftThreading,
  forwardedAttachments,
  onRemoveForwardedAttachment,
  onSendEmail,
  onDraftCreated,
  onClose,
  closeRef,
  onReopen,
  className,
  autofocus = false,
  settingsLoading = false,
  editorClassName,
  otherMailboxes = false,
  initialUnsaved = false,
}: EmailComposerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [showDiscardConfirmation, setShowDiscardConfirmation] = useState(false);
  const { data: aliases } = useEmailAliases();
  const { data: connections } = useConnections();
  const { data: activeConnection } = useActiveConnection();
  const fromOptions = useMemo(
    () => [
      ...(aliases ?? []),
      ...(otherMailboxes
        ? (connections?.connections ?? [])
            .filter(
              (c) => c.id !== activeConnection?.id && !connections?.disconnectedIds.includes(c.id),
            )
            .map((c) => ({
              email: c.email,
              name: emailProviders.find((p) => p.providerId === c.providerId)?.name ?? c.name ?? '',
            }))
        : []),
    ],
    [aliases, connections, activeConnection?.id, otherMailboxes],
  );
  const { data: settings } = useSettings();
  const [pickedNames, setPickedNames] = useState(new Map<string, string>());
  const [showCc, setShowCc] = useState(initialCc.length > 0);
  const [showBcc, setShowBcc] = useState(initialBcc.length > 0);
  const [isLoading, setIsLoading] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [messageLength, setMessageLength] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const toInputRef = useRef<HTMLInputElement>(null);
  const [isComposeOpen, setIsComposeOpen] = useQueryState('isComposeOpen');
  // Never the page's: a new email can be open over a conversation it has nothing to do with.
  const threadId = draftThreading?.threadId ?? null;
  const { data: emailData } = useThreadById(threadId);
  const [draftId, setDraftId] = useQueryState('draftId');
  const [aiGeneratedMessage, setAiGeneratedMessage] = useState<string | null>(null);
  const [aiIsLoading, setAiIsLoading] = useState(false);
  const aiEnabled = useAiEnabled();
  const [isGeneratingSubject, setIsGeneratingSubject] = useState(false);
  const [showLeaveConfirmation, setShowLeaveConfirmation] = useState(false);
  /** The send that waits for an answer about its missing attachment. */
  const [unattachedSend, setUnattachedSend] = useState<{ at?: string } | null>(null);
  const [sendError, setSendError] = useState<ReactNode>(null);
  // Its text, for when the composer goes before that state is shown.
  const sendErrorRef = useRef('');
  const showSendError = (text: string, shown: ReactNode = text) => {
    sendErrorRef.current = text;
    setSendError(shown);
  };
  const [originalAttachments, setOriginalAttachments] = useState<File[]>(initialAttachments);
  const [imageQuality, setImageQuality] = useState<ImageQuality>(
    settings?.settings?.imageCompression || 'medium',
  );
  const [activeReplyId] = useQueryState('activeReplyId');
  const [toggleToolbar, setToggleToolbar] = useState(false);
  const [signatureId, setSignatureId] = useState(initialSignatureId);
  const navigate = useNavigate();
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      to: initialTo,
      cc: initialCc,
      bcc: initialBcc,
      subject: initialSubject,
      message: initialMessage,
      attachments: initialAttachments,
      // Filled by the effect below, which knows which addresses belong to this mailbox.
      fromEmail: initialFromEmail || '',
    },
  });
  const { watch, setValue, getValues } = form;
  // What is in no draft counts as written, all of it.
  const startedWith = useRef({
    ...getValues(),
    ...(initialUnsaved && { to: [], cc: [], bcc: [], subject: '' }),
  });

  // Refs used by long-lived callbacks (editor keymaps, document listeners, unmount cleanup)
  // so they always see current values instead of the first render's.
  const draftIdRef = useRef<string | null>(draftId ?? initialDraftId ?? null);
  useEffect(() => {
    // Reflect a resumed draft in the URL so the rest of the app (and a reload) sees it.
    if (initialDraftId && !draftId) void setDraftId(initialDraftId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!draftId) return;
    draftIdRef.current = draftId;
    draftOpened(draftId);
  }, [draftId]);
  const savingRef = useRef<Promise<string | null> | null>(null);
  // Not while sending: a save that ends after its send would leave a draft, or an error, of an
  // email that went.
  const { hasUnsavedChanges, hasUnsavedChangesRef, setHasUnsavedChanges } = useAutosave(
    () => {
      if (!savingRef.current) void saveDraft();
    },
    initialUnsaved,
    isSending,
  );
  const handleCloseRef = useRef<() => Promise<unknown>>(async () => {});
  const mountedRef = useRef(true);
  const discardedRef = useRef(false);
  /** Closing also saves text it opened with, which nobody touched and no draft has. */
  const closingRef = useRef(false);
  const leaveRef = useRef(async () => {});
  const openedIn = useRef(tabMailbox());
  const mailboxGoneRef = useRef(false);
  const openedOn = useRef(window.location.pathname);
  const reopenOnPage = useReopen();
  const sendingRef = useRef(false);
  const saveErrorRef = useRef<string | number>(undefined);
  /** Ends the saves still tried after this is gone. */
  const tryingRef = useRef<AbortController>(undefined);
  const processAndSetAttachments = useCallback(
    async (filesToProcess: File[], quality: ImageQuality, showToast: boolean = false) => {
      if (filesToProcess.length === 0) {
        setValue('attachments', [], { shouldDirty: true });
        return;
      }

      try {
        const compressedFiles = await compressImages(filesToProcess, {
          quality,
          maxWidth: 1920,
          maxHeight: 1080,
        });

        if (compressedFiles.length !== filesToProcess.length) {
          console.warn('Compressed files array length mismatch:', {
            original: filesToProcess.length,
            compressed: compressedFiles.length,
          });
          setValue('attachments', filesToProcess, { shouldDirty: true });
          setHasUnsavedChanges(true);
          if (showToast) {
            toast.error(m['common.composer.compressionFailed']());
          }
          return;
        }

        setValue('attachments', compressedFiles, { shouldDirty: true });
        setHasUnsavedChanges(true);

        if (showToast && quality !== 'original') {
          let totalOriginalSize = 0;
          let totalCompressedSize = 0;

          const imageFilesExist = filesToProcess.some((f) => f.type.startsWith('image/'));

          if (imageFilesExist) {
            filesToProcess.forEach((originalFile, index) => {
              if (originalFile.type.startsWith('image/') && compressedFiles[index]) {
                totalOriginalSize += originalFile.size;
                totalCompressedSize += compressedFiles[index].size;
              }
            });

            if (totalOriginalSize > totalCompressedSize) {
              const savings = (
                ((totalOriginalSize - totalCompressedSize) / totalOriginalSize) *
                100
              ).toFixed(1);
              if (parseFloat(savings) > 0.1) {
                toast.success(m['common.composer.compressed']({ savings }));
              }
            }
          }
        }
      } catch (error) {
        console.error('Error compressing images:', error);
        setValue('attachments', filesToProcess, { shouldDirty: true });
        setHasUnsavedChanges(true);
        if (showToast) {
          toast.error(m['common.composer.compressionFailed']());
        }
      }
    },
    [setValue, setHasUnsavedChanges],
  );

  const attachmentKeywords = [
    'attachment',
    'attached',
    'attaching',
    'see the file',
    'see the files',
  ];

  const trpc = useTRPC();
  const { mutateAsync: aiCompose } = useMutation(trpc.ai.compose.mutationOptions());
  const { drafts } = useTRPCClient();
  /** Its draft is in the mailbox it was written in, whichever is open when the request leaves. */
  const inItsMailbox = () => ({
    context: { mailbox: openedIn.current },
    signal: tryingRef.current?.signal,
  });
  const { mutateAsync: createDraft } = useMutation({
    ...trpc.drafts.create.mutationOptions(),
    mutationFn: (draft) => drafts.create.mutate(draft, inItsMailbox()),
  });
  const { mutateAsync: deleteDraft } = useMutation({
    ...trpc.drafts.delete.mutationOptions(),
    mutationFn: (draft) => drafts.delete.mutate(draft, inItsMailbox()),
  });
  const draftsChanged = useDraftsChanged();
  const { mutateAsync: generateEmailSubject } = useMutation(
    trpc.ai.generateEmailSubject.mutationOptions(),
  );
  useEffect(() => {
    if (isComposeOpen === 'true' && toInputRef.current) {
      toInputRef.current.focus();
    }
  }, [isComposeOpen]);

  // Reply prefill: the initial values arrive through useForm defaults. When the key changes
  // later (Reply -> Reply all, or a different message), swap recipients/subject but keep the
  // body. Deliberately NOT keyed on the thread data, so a background refetch can never wipe
  // what the user has typed.
  const appliedPrefillKey = useRef(prefill?.key);
  useEffect(() => {
    if (!prefill || appliedPrefillKey.current === prefill.key) return;
    appliedPrefillKey.current = prefill.key;
    if (prefill.fromEmail) setValue('fromEmail', prefill.fromEmail);
    const { to, cc, subject } = prefill;
    setValue('to', to);
    setValue('cc', cc);
    setValue('subject', subject);
    startedWith.current = { ...startedWith.current, to, cc, subject };
    setShowCc(prefill.cc.length > 0);
    setHasUnsavedChanges(true);
  }, [prefill, setValue, setHasUnsavedChanges]);

  // keep fromEmail in sync when settings or aliases load afterwards, unless the caller or the user
  // chose one the mailbox still has.
  useEffect(() => {
    // It may be another mailbox's address.
    if (initialFromEmail && !connections) return;
    // The default is per mailbox: its own choice, where it keeps one. The setting counts only if
    // it is this mailbox's own alias ('' until set). Other mailboxes in From are a choice, never the default.
    const preferred = [
      aliases?.find((a) => a.isDefault)?.email,
      settings?.settings?.defaultEmailAlias,
      aliases?.find((a) => a.primary)?.email,
      aliases?.[0]?.email,
    ].find((email) => email && aliases?.some((a) => a.email === email));

    const current = form.getValues('fromEmail') ?? '';
    const chosen = fromOptions.find((a) => a.email.toLowerCase() === current.toLowerCase());
    const next = chosen?.email ?? preferred;
    if (next && next !== current) form.setValue('fromEmail', next, { shouldDirty: false });
  }, [settings?.settings?.defaultEmailAlias, aliases, fromOptions, connections, initialFromEmail]);

  const toEmails = watch('to');
  const ccEmails = watch('cc');
  const bccEmails = watch('bcc');
  const subjectInput = watch('subject');
  const attachments = watch('attachments');
  const fromEmail = watch('fromEmail');
  const sendFrom = connections?.connections.find((c) => c.email === fromEmail) ?? activeConnection;
  const maxDays = scheduleDays(sendFrom?.capabilities);
  // A new email fills a phone's screen, with Send at the top, clear of the keyboard.
  const phone = useIsMobile() && !replyContext;

  // Shown as they will go out; the server adds them when the email is sent.
  const { data: organizations } = useQuery(trpc.team.signatures.queryOptions());
  const sendFromId = sendFrom?.id ?? '';
  const signature =
    settings &&
    signatureFor(settings.settings, {
      connectionId: sendFromId,
      reply: !!replyContext,
      signatureId,
    });
  const organization = organizations?.find((o) => o.connectionId === sendFromId && o.html);

  const handleAttachment = useCallback(
    async (newFiles: File[]) => {
      if (newFiles && newFiles.length > 0) {
        const newOriginals = [...originalAttachments, ...newFiles];
        setOriginalAttachments(newOriginals);
        await processAndSetAttachments(newOriginals, imageQuality, true);
      }
    },
    [originalAttachments, processAndSetAttachments, imageQuality],
  );

  const removeAttachment = async (index: number) => {
    const newOriginals = originalAttachments.filter((_, i) => i !== index);
    setOriginalAttachments(newOriginals);
    await processAndSetAttachments(newOriginals, imageQuality);
    setHasUnsavedChanges(true);
  };

  // The editor is created once, so its keyboard handlers must go through a ref; otherwise
  // Cmd+Enter would run the first render's handleSend (stale Cc/Bcc visibility, stale draft id).
  const handleSendRef = useRef<() => Promise<void>>(async () => {});

  const editor = useComposeEditor({
    initialValue: initialMessage,
    isReadOnly: isLoading,
    onLengthChange: (length) => {
      setHasUnsavedChanges(true);
      setMessageLength(length);
    },
    onModEnter: () => {
      void handleSendRef.current();
      return true;
    },
    onAttachmentsChange: async (files) => {
      await handleAttachment(files);
    },
    placeholder: replyContext
      ? m['common.composer.replyPlaceholder']()
      : m['common.composer.bodyPlaceholder'](),
    autofocus,
  });

  // A draft (or restored content) can arrive after the editor was created. Fill it in as long
  // as the user hasn't started typing.
  const seededMessage = useRef(initialMessage);
  useEffect(() => {
    if (!editor || !initialMessage || seededMessage.current === initialMessage) return;
    if (editor.getText().trim().length > 0) return;
    seededMessage.current = initialMessage;
    editor.commands.setContent(initialMessage, false);
    editor.commands.focus('end');
  }, [editor, initialMessage]);

  // Text the editor starts with counts too; it reports a length only for changes.
  useEffect(() => {
    if (editor) setMessageLength(editor.getText().length);
  }, [editor, initialMessage]);

  // Add effect to focus editor when component mounts
  useEffect(() => {
    if (autofocus && editor) {
      const timeoutId = setTimeout(() => {
        editor.commands.focus('end');
      }, 100);
      return () => clearTimeout(timeoutId);
    }
  }, [editor, autofocus]);

  /** Text, a file, or recipients or a subject that differ from what it opened with. */
  const hasContent = useCallback(
    () =>
      worthADraft(
        { ...getValues(), text: editor?.getText() ?? '' },
        { ...startedWith.current, text: '' },
      ),
    [editor, getValues],
  );

  // Prevent browser navigation/refresh when there's unsaved content
  useEffect(() => {
    if (!editor) return;

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if ((hasUnsavedChangesRef.current || sendingRef.current) && hasContent()) {
        e.preventDefault();
        e.returnValue = ''; // Required for Chrome
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [editor, hasContent, hasUnsavedChangesRef]);

  const inReply = !!replyContext;
  // Escape closes the composer (keeping the draft) - but a reply only when focus is inside it, so
  // it doesn't hijack Escape for the rest of the app.
  useEffect(() => {
    if (!editor) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (inReply && !rootRef.current?.contains(document.activeElement)) return;
      // Let open popovers/menus/dialogs handle their own Escape (but a dialog that merely
      // contains this composer, like the compose modal, doesn't count).
      if (document.querySelector('[role="menu"], [role="listbox"]')) return;
      const dialogs = Array.from(
        document.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
      );
      if (dialogs.some((d) => !d.contains(rootRef.current))) return;
      e.preventDefault();
      e.stopPropagation();
      void handleCloseRef.current();
    };

    document.addEventListener('keydown', handleKeyDown, true); // Use capture phase
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [editor, inReply]);

  const proceedWithSend = async (scheduledAt?: string) => {
    if (isLoading || sendingRef.current) return;
    showSendError('');
    try {
      const values = getValues();

      // Validate recipient field
      if (!values.to || values.to.length === 0) {
        toast.error(m['common.composer.noRecipient']());
        return;
      }
      if (!editor.getText().trim() && !(values.attachments?.length ?? 0)) {
        toast.error(m['common.composer.emptyMessage']());
        return;
      }

      if (!navigator.onLine) return showSendError(m['outbox.offline']());

      sendingRef.current = true;
      setIsSending(true);
      setIsLoading(true);
      setAiGeneratedMessage(null);
      // No draft save first: the send carries the current content and deletes any saved draft.
      // Only an autosave already running is awaited, so it can't leave a draft behind.
      if (savingRef.current) await savingRef.current.catch(() => null);
      const savedDraftId = draftIdRef.current;
      const message = editor.getHTML();

      await onSendEmail({
        to: values.to,
        cc: showCc ? values.cc : undefined,
        bcc: showBcc ? values.bcc : undefined,
        subject: values.subject,
        message,
        attachments: values.attachments || [],
        fromEmail: values.fromEmail,
        draftId: savedDraftId,
        signatureId,
        scheduledAt,
        isOpen: () => mountedRef.current,
        keep: async () => {
          const attachments = await serializeFiles(values.attachments ?? []);
          return writeDraft({ ...values, attachments }, message, savedDraftId);
        },
      });
      if (!mountedRef.current) return;
      setHasUnsavedChanges(false);

      // The box sweeps down toward the toast (bottom centre) before it closes.
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
        await rootRef.current?.animate(
          [{}, { transform: 'translateY(45%) scale(0.4)', opacity: 0 }],
          { duration: 220, easing: 'ease-in', fill: 'forwards' },
        ).finished;
      // Closed meanwhile, as pressing Undo does: what is open now may be the undone email.
      if (!mountedRef.current) return;

      editor.commands.clearContent(false);
      form.reset();
      void setDraftId(null);
      if (replyContext) onClose?.();
      else void setIsComposeOpen(null);
    } catch (error) {
      console.error('Error sending email:', error);
      if (!mountedRef.current) return;
      setHasUnsavedChanges(true);
      const text = sendErrorText(error);
      showSendError(
        text,
        reasonOf(error) === 'noPostalAddress' ? (
          <>
            {text}. {/* In a tab of its own: the email stays as it is. */}
            <Link to="/settings/sending" target="_blank" className="font-medium underline">
              {m['sending.addPostalAddress']()}
            </Link>
          </>
        ) : (
          text
        ),
      );
    } finally {
      sendingRef.current = false;
      setIsSending(false);
      setIsLoading(false);
    }
  };

  const handleSend = async (scheduledAt?: string) => {
    const values = getValues();
    const messageText = editor.getText().toLowerCase();
    const hasAttachmentKeywords = attachmentKeywords.some((keyword) => {
      const regex = new RegExp(`\\b${keyword.replace(/\s+/g, '\\s+')}\\b`, 'i');
      return regex.test(messageText);
    });

    if (
      hasAttachmentKeywords &&
      (!values.attachments || values.attachments.length === 0) &&
      !forwardedAttachments?.length
    ) {
      setUnattachedSend({ at: scheduledAt });
      return;
    }

    await proceedWithSend(scheduledAt);
  };

  const threadContent: ThreadContent = useMemo(() => {
    if (!emailData) return [];
    return emailData.messages.map((message) => {
      return {
        body: message.decodedBody ?? '',
        from: message.sender.name ?? message.sender.email,
        to: message.to.reduce<string[]>((to, recipient) => {
          if (recipient.name) {
            to.push(recipient.name);
          }
          return to;
        }, []),
        cc: message.cc?.reduce<string[]>((cc, recipient) => {
          if (recipient.name) {
            cc.push(recipient.name);
          }
          return cc;
        }, []),
        subject: message.subject,
      };
    });
  }, [emailData]);

  const handleAiGenerate = async () => {
    try {
      setIsLoading(true);
      setAiIsLoading(true);
      const values = getValues();

      const result = await aiCompose({
        prompt: editor.getText(),
        emailSubject: values.subject,
        to: values.to,
        cc: values.cc,
        threadMessages: threadContent,
      });

      setAiGeneratedMessage(result.newBody);
      // toast.success('Email generated successfully');
    } catch (error) {
      console.error('Error generating AI email:', error);
      toast.error(m['common.composer.generateFailed']());
    } finally {
      setIsLoading(false);
      setAiIsLoading(false);
    }
  };

  type Files = Awaited<ReturnType<typeof serializeFiles>>;
  /** Puts an email in the draft `id`, or in a new one. Returns the draft it is in. */
  const writeDraft = useCallback(
    async (
      email: Omit<z.infer<typeof schema>, 'attachments'> & { attachments: Files },
      message: string,
      id: string | null,
    ) => {
      const saved = await createDraft({
        to: email.to.join(', '),
        cc: email.cc?.join(', '),
        bcc: email.bcc?.join(', '),
        subject: email.subject,
        message,
        attachments: email.attachments,
        id,
        threadId: null,
        fromEmail: email.fromEmail ? email.fromEmail : null,
        signatureId,
        // Its conversation went with its mailbox.
        ...(!mailboxGoneRef.current && draftThreading),
      });
      return saved?.id ?? id;
    },
    [createDraft, draftThreading, signatureId],
  );

  const saveDraft = useCallback(async (): Promise<string | null> => {
    // Serialize saves so a send never races an in-flight autosave (which used to make
    // Cmd+Enter silently do nothing, or create a second draft).
    if (savingRef.current) await savingRef.current.catch(() => null);
    if (!hasUnsavedChangesRef.current && (!closingRef.current || draftIdRef.current))
      return draftIdRef.current;
    if (aiGeneratedMessage || aiIsLoading || isGeneratingSubject) return draftIdRef.current;

    const values = getValues();
    const messageText = editor.getText();
    const html = editor.getHTML();

    setHasUnsavedChanges(false);

    // Don't create a new draft for content that is exactly what we were seeded with.
    const seeded = html === initialMessage.trim() ? messageText : '';
    if (
      !closingRef.current &&
      !initialUnsaved &&
      !draftIdRef.current &&
      !worthADraft({ ...values, text: messageText }, { ...startedWith.current, text: seeded })
    )
      return null;

    const write = async (): Promise<string | null> => {
      setIsSavingDraft(true);
      try {
        const attachments = await serializeFiles(values.attachments ?? []);
        const id = await writeDraft({ ...values, attachments }, html, draftIdRef.current);
        if (id && id !== draftIdRef.current) {
          draftIdRef.current = id;
          // Never write into the URL after unmount: it would leak into the next composer.
          if (mountedRef.current) {
            onDraftCreated?.(id);
            void setDraftId(id);
          }
        }
        if (id) {
          const queryKey = trpc.drafts.get.queryKey({ id });
          // Opened again, a draft starts from this copy: it must hold what was just saved.
          seededMessage.current = html;
          queryClient.setQueryData(
            queryKey,
            (old) =>
              old && {
                ...old,
                to: values.to,
                cc: values.cc,
                bcc: values.bcc,
                subject: values.subject,
                content: html,
                fromEmail: values.fromEmail || old.fromEmail,
                signatureId,
                attachments: attachments.map((file) => ({
                  filename: file.name,
                  mimeType: file.type,
                  size: file.size,
                  body: file.base64,
                })),
              },
          );
          void queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
        }
        saveErrorRef.current = undefined;
        if (mountedRef.current) setLastSavedAt(Date.now());
        return id;
      } catch (error) {
        const reason = reasonOf(error);
        // Its mailbox was removed, and the tab shows another one now: it goes on there.
        if (reason === 'openMailboxGone' && openedIn.current !== tabMailbox()) {
          openedIn.current = tabMailbox();
          mailboxGoneRef.current = true;
          return await write();
        }
        // Sent, on its way or deleted: what is written here goes on as its own draft.
        if ((reason === 'draftGone' || reason === 'emailWaiting') && draftIdRef.current) {
          draftIdRef.current = null;
          return await write();
        }
        console.error('Error saving draft:', error);
        // Left, sent or discarded, it is no news here: `leave` or the send says what is lost.
        if (mountedRef.current && !sendingRef.current && !discardedRef.current)
          saveErrorRef.current ??= toast.error(m['common.composer.saveDraftFailed']());
        // Keep it dirty so the next autosave retries instead of silently dropping changes.
        setHasUnsavedChanges(true);
        return draftIdRef.current;
      } finally {
        if (mountedRef.current) setIsSavingDraft(false);
        savingRef.current = null;
      }
    };
    const run = write();
    savingRef.current = run;
    return run;
  }, [
    getValues,
    editor,
    initialMessage,
    initialUnsaved,
    aiGeneratedMessage,
    aiIsLoading,
    isGeneratingSubject,
    signatureId,
    writeDraft,
    setDraftId,
    onDraftCreated,
    queryClient,
    trpc,
    hasUnsavedChangesRef,
    setHasUnsavedChanges,
  ]);

  const handleGenerateSubject = async () => {
    try {
      setIsGeneratingSubject(true);
      const messageText = editor.getText().trim();

      if (!messageText) {
        toast.error(m['common.composer.needContent']());
        return;
      }

      const { subject } = await generateEmailSubject({ message: messageText });
      setValue('subject', subject);
      setHasUnsavedChanges(true);
    } catch (error) {
      console.error('Error generating subject:', error);
      toast.error(m['common.composer.subjectFailed']());
    } finally {
      setIsGeneratingSubject(false);
    }
  };

  /** It goes without being closed: saves what isn't, and offers it again if that fails. */
  const leave = async () => {
    // Its error goes with it. One that stays gets a notice of its own: this one may be fading.
    if (saveErrorRef.current !== undefined) toast.dismiss(saveErrorRef.current);
    // A send offers its email again itself.
    if (discardedRef.current || sendingRef.current) return;
    const mailbox = openedIn.current ?? tabMailbox();
    const { attachments = [], ...values } = getValues();
    const written = hasContent() && {
      ...values,
      attachments,
      message: editor.getHTML(),
      signatureId,
    };
    // A reply goes when its mailbox is gone, and any draft with it.
    if (written && inReply && mailbox !== tabMailbox()) return onReopen(written, null, true);
    // A send error shown here goes with it too, maybe before anyone could read it.
    const refused = sendErrorRef.current;
    if (!refused && !hasUnsavedChangesRef.current && !savingRef.current) return;
    const settle = keepPage();
    const trying = untilOpened(draftIdRef.current);
    await saveDraft();
    const saved = !hasUnsavedChangesRef.current;
    if (!written || refused || saved) trying.abort();
    if (!written || (!refused && saved)) return settle();
    const reopen = () =>
      void reopenOnPage({ mailbox, page: openedOn.current, answers: inReply }, (moved) =>
        onReopen(written, draftIdRef.current, moved),
      );
    if (refused) return void offerAgain(refused, reopen, { settle });
    tryingRef.current = trying;
    const save = async () => {
      const draft = draftIdRef.current;
      // Fails for one thrown away meanwhile: saved, it would come back as a new draft.
      if (draft) await drafts.get.query({ id: draft }, inItsMailbox());
      const files = await serializeFiles(attachments);
      const id = await writeDraft({ ...written, attachments: files }, written.message, draft);
      // Opened again, a draft starts from this copy, which has the words before these.
      if (id) queryClient.removeQueries({ queryKey: trpc.drafts.get.queryKey({ id }) });
    };
    offerDraftAgain(m['common.composer.saveDraftFailed'](), reopen, {
      save,
      // Each may make a new draft, if only its answer was lost. Offline, one waits and counts once.
      tries: draftIdRef.current ? Infinity : 5,
      trying,
      settle,
    });
  };

  // Closing keeps the work: save the draft and go. Only ask when it couldn't be saved, because
  // then closing really would lose the text.
  /** False when it stayed open to ask first. */
  const handleClose = async () => {
    // Opened from Drafts and left as it was: there is nothing to save, or to say about it.
    const untouched =
      draftIdRef.current && !lastSavedAt && !hasUnsavedChangesRef.current && !savingRef.current;
    // One on its way goes on without this, and offers to open again if it fails.
    if (sendingRef.current || untouched || !hasContent()) {
      onClose?.();
      return true;
    }
    closingRef.current = true;
    const id = await saveDraft();
    closingRef.current = false;
    // Gone meanwhile: what is open now is another email.
    if (!mountedRef.current) return true;
    if (id && !hasUnsavedChangesRef.current) {
      // `leave` says that it was not sent.
      if (!sendErrorRef.current) toast(m['common.composer.draftSaved']());
      onClose?.();
      return true;
    }
    setShowLeaveConfirmation(true);
    return false;
  };

  const confirmLeave = () => {
    setShowLeaveConfirmation(false);
    setHasUnsavedChanges(false);
    discardedRef.current = true;
    onClose?.();
  };

  const cancelLeave = () => {
    setShowLeaveConfirmation(false);
  };

  const discardDraft = async () => {
    setShowDiscardConfirmation(false);
    discardedRef.current = true;
    setHasUnsavedChanges(false);
    if (savingRef.current) await savingRef.current.catch(() => null);
    const id = draftIdRef.current;
    if (id) {
      try {
        await deleteDraft({ id });
        void draftsChanged();
      } catch (error) {
        console.error('Failed to delete draft:', error);
        // Its mailbox was removed, and the draft with it.
        if (reasonOf(error) !== 'openMailboxGone')
          toast.error(m['common.composer.deleteDraftFailed']());
      }
    }
    toast(m['common.composer.draftDiscarded']());
    if (!mountedRef.current) return;
    void setDraftId(null);
    onClose?.();
  };

  const requestDiscard = () => {
    if (hasContent() || draftIdRef.current) setShowDiscardConfirmation(true);
    else onClose?.();
  };

  // Keep long-lived callbacks pointed at the latest closures (assigned after commit, not render).
  useLayoutEffect(() => {
    handleSendRef.current = handleSend;
    handleCloseRef.current = handleClose;
    if (closeRef) closeRef.current = handleClose;
    leaveRef.current = leave;
    openedIn.current ??= tabMailbox(); // none until the server has said
  });

  // Navigating away (closing the thread, switching threads) unmounts us without going through
  // handleClose. Flush whatever hasn't been autosaved yet instead of dropping it.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void leaveRef.current();
    };
  }, []);

  // Only attach files pasted into this composer (it used to grab pastes anywhere on the page).
  // Images pasted into the editor itself are inlined by the editor, so leave those alone.
  useEffect(() => {
    const handlePasteFiles = (event: ClipboardEvent) => {
      const clipboardData = event.clipboardData;
      if (!clipboardData || !clipboardData.files.length) return;
      const target = event.target as Node | null;
      if (!target || !rootRef.current?.contains(target)) return;

      const pastedFiles = Array.from(clipboardData.files);
      const inEditor = !!editor?.view.dom.contains(target);
      if (inEditor && pastedFiles.every((f) => INLINE_IMAGE_TYPES.has(f.type))) return;

      event.preventDefault();
      void handleAttachment(pastedFiles);
      toast.success(m['common.composer.filesAttached']({ count: pastedFiles.length }));
    };

    document.addEventListener('paste', handlePasteFiles);
    return () => {
      document.removeEventListener('paste', handlePasteFiles);
    };
  }, [handleAttachment, editor]);

  // useHotkeys('meta+y', async (e) => {
  //   if (!editor.getText().trim().length && !subjectInput.trim().length) {
  //     toast.error('Please enter a subject or a message');
  //     return;
  //   }
  //   if (!subjectInput.trim()) {
  //     await handleGenerateSubject();
  //   }
  //   setAiGeneratedMessage(null);
  //   await handleAiGenerate();
  // });

  const handleQualityChange = async (newQuality: ImageQuality) => {
    setImageQuality(newQuality);
    await processAndSetAttachments(originalAttachments, newQuality, true);
  };

  const replaceEmojiShortcodes = (text: string): string => {
    if (!text.trim().length || !text.includes(':')) return text;
    return text.replace(shortcodeRegex, (match, shortcode): string => {
      const emoji = gitHubEmojis.find(
        (e) => e.shortcodes.includes(shortcode) || e.name === shortcode,
      );
      return emoji?.emoji ?? match;
    });
  };

  const labelFor = (email: string) =>
    email.match(/^"?(.*?)"?\s*<[^>]+>$/)?.[1] ||
    displayNames?.get(email.toLowerCase()) ||
    pickedNames.get(email) ||
    email;
  const recipients = (field: 'to' | 'cc' | 'bcc') => ({
    label: m[`common.mailDisplay.${field}`](),
    emails: getValues(field) ?? [],
    onChange: (emails: string[]) => {
      setValue(field, emails);
      setHasUnsavedChanges(true);
    },
    connectionId: sendFrom?.id,
    labelFor,
    onNamed: (email: string, name: string) =>
      setPickedNames((names) => new Map(names).set(email, name)),
  });
  const noReplyRecipients = (toEmails ?? []).filter((email) => isLikelyNoReply(email));
  const ModeIcon =
    replyContext?.mode === 'forward'
      ? Forward
      : replyContext?.mode === 'replyAll'
        ? ReplyAll
        : Reply;
  const modeLabel =
    replyContext?.mode === 'forward'
      ? m['common.composer.forward']()
      : replyContext?.mode === 'replyAll'
        ? m['common.threadDisplay.replyAll']()
        : m['common.composer.reply']();

  const sendButtons = (
    <div className="flex">
      <Button
        size={'xs'}
        onClick={() => void handleSend()}
        disabled={isLoading || settingsLoading}
        className={cn(maxDays !== undefined && 'rounded-r-none')}
      >
        <div className="flex items-center justify-center">
          <div className="text-primary-foreground text-center text-sm leading-none">
            <span>{m['common.replyCompose.send']()}</span>
          </div>
        </div>
        <div className="bg-primary-foreground/10 hidden h-5 items-center justify-center gap-1 rounded-sm px-1 md:flex">
          <Command className="text-primary-foreground h-3.5 w-3.5" />
          <CurvedArrow className="fill-primary-foreground mt-1.5 h-4 w-4" />
        </div>
      </Button>
      {maxDays !== undefined && (
        <SendLater
          maxDays={maxDays}
          disabled={isLoading || settingsLoading}
          onPick={(at) => void handleSend(at)}
        />
      )}
    </div>
  );
  const sendProblem = sendError && (
    <p role="alert" className="text-destructive text-sm">
      {sendError}
    </p>
  );

  return (
    <div
      ref={rootRef}
      data-composer
      className={cn(
        'bg-canvas dark:bg-raised flex max-h-[500px] w-full max-w-[750px] flex-col overflow-hidden rounded-2xl shadow-sm',
        className,
      )}
    >
      <div className="no-scrollbar dark:bg-panelDark flex min-h-0 flex-1 flex-col overflow-y-auto rounded-2xl">
        {replyContext ? (
          <div className="text-muted-foreground flex shrink-0 items-center gap-2 px-3 pt-2.5 text-sm">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="text-foreground hover:bg-foreground/5 dark:hover:bg-foreground/10 flex items-center gap-1 rounded-md px-1 py-0.5 font-medium"
                  aria-label={m['common.composer.changeReplyType']({ mode: modeLabel })}
                >
                  <ModeIcon className="h-3.5 w-3.5" />
                  <span>{modeLabel}</span>
                  <ChevronDown className="h-3 w-3 opacity-60" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="z-99999">
                <DropdownMenuItem onClick={() => replyContext.onModeChange('reply')}>
                  <Reply className="mr-2 h-4 w-4" /> {m['common.composer.reply']()}
                </DropdownMenuItem>
                {replyContext.canReplyAll ? (
                  <DropdownMenuItem onClick={() => replyContext.onModeChange('replyAll')}>
                    <ReplyAll className="mr-2 h-4 w-4" /> {m['common.threadDisplay.replyAll']()}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onClick={() => replyContext.onModeChange('forward')}>
                  <Forward className="mr-2 h-4 w-4" /> {m['common.composer.forward']()}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {replyContext.senderName || replyContext.senderEmail ? (
              <span className="min-w-0 truncate" title={replyContext.senderEmail}>
                {replyContext.mode === 'forward'
                  ? m['common.composer.messageFrom']()
                  : m['common.composer.replyingTo']()}{' '}
                <span className="text-foreground dark:text-foreground/90">
                  {replyContext.senderName || replyContext.senderEmail}
                </span>
              </span>
            ) : null}
            {onClose ? (
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      tabIndex={-1}
                      className="hover:bg-foreground/5 dark:hover:bg-foreground/10 ml-auto flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
                      onClick={() => void handleClose()}
                      aria-label={m['common.composer.closeKeepDraft']()}
                    >
                      <X className="fill-muted-foreground h-3.5 w-3.5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{m['common.composer.closeHint']()}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            ) : null}
          </div>
        ) : null}
        {phone && (
          <div className="shrink-0 space-y-2 px-3 pt-[max(12px,env(safe-area-inset-top))]">
            <div className="flex items-center justify-between">
              <button
                type="button"
                className="-ml-2 p-2"
                onClick={() => void handleClose()}
                aria-label={m['common.composer.closeKeepDraft']()}
              >
                <X className="fill-muted-foreground h-4 w-4" />
              </button>
              {sendButtons}
            </div>
            {sendProblem}
          </div>
        )}
        {/* What is written while the email is on its way would be in neither the email nor a draft. */}
        <div inert={isSending} className="contents">
          {/* To, Cc, Bcc */}
          <div className="border-hairline shrink-0 overflow-y-auto border-b pb-2">
            <div className="flex flex-col gap-2 pt-3">
              <RecipientField {...recipients('to')} inputRef={toInputRef}>
                <div className="flex gap-2">
                  <button
                    tabIndex={-1}
                    className="text-muted-foreground hover:text-muted-foreground flex h-full items-center gap-2 text-sm font-medium"
                    onClick={() => setShowCc(!showCc)}
                  >
                    <span>{m['common.mailDisplay.cc']()}</span>
                  </button>
                  <button
                    tabIndex={-1}
                    className="text-muted-foreground hover:text-muted-foreground flex h-full items-center gap-2 text-sm font-medium"
                    onClick={() => setShowBcc(!showBcc)}
                  >
                    <span>{m['common.mailDisplay.bcc']()}</span>
                  </button>
                  {onClose && !replyContext && !phone && (
                    <button
                      tabIndex={-1}
                      className="text-muted-foreground hover:text-muted-foreground flex h-full items-center gap-2 text-sm font-medium"
                      onClick={handleClose}
                    >
                      <X className="fill-muted-foreground h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </RecipientField>
              {showCc && <RecipientField {...recipients('cc')} />}
              {showBcc && <RecipientField {...recipients('bcc')} />}
            </div>
          </div>

          {noReplyRecipients.length > 0 ? (
            <div className="border-hairline bg-warning/10 text-warning flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs">
              <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 truncate">
                {m['common.composer.automatedRecipients']({
                  count: noReplyRecipients.length,
                  address: noReplyRecipients[0] ?? '',
                })}
              </span>
            </div>
          ) : null}

          {/* Subject */}
          {!activeReplyId || replyContext?.mode === 'forward' ? (
            <div className="flex items-center gap-2 border-b p-3">
              <p className="text-muted-foreground text-sm font-medium">
                {m['common.composer.subjectLabel']()}
              </p>
              <input
                className="text-foreground placeholder:text-muted-foreground dark:text-foreground/90 h-4 w-full bg-transparent text-sm font-normal leading-normal focus:outline-none"
                placeholder={m['common.composer.subjectPlaceholder']()}
                value={subjectInput}
                onChange={(e) => {
                  const value = replaceEmojiShortcodes(e.target.value);
                  setValue('subject', value);
                  setHasUnsavedChanges(true);
                }}
              />
              {aiEnabled && (
                <button
                  onClick={handleGenerateSubject}
                  disabled={isLoading || isGeneratingSubject || messageLength < 1}
                >
                  <div className="flex items-center justify-center gap-2.5 pl-0.5">
                    <div className="flex h-5 items-center justify-center gap-1 rounded-sm">
                      {isGeneratingSubject ? (
                        <Loader className="fill-foreground h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="fill-foreground h-3.5 w-3.5" />
                      )}
                    </div>
                  </div>
                </button>
              )}
            </div>
          ) : null}

          {/* From */}
          {fromOptions.length > 0 ? (
            <div className="flex items-center gap-2 border-b p-3">
              <p className="text-muted-foreground text-sm font-medium">
                {m['common.composer.fromLabel']()}
              </p>
              <Select
                value={fromEmail || ''}
                onValueChange={(value) => {
                  setValue('fromEmail', value);
                  setHasUnsavedChanges(true);
                }}
              >
                <SelectTrigger className="text-foreground placeholder:text-muted-foreground dark:text-foreground/90 h-auto min-h-6 min-w-0 flex-1 whitespace-normal border-0 bg-transparent p-0 text-left text-sm font-normal shadow-none focus:outline-none focus:ring-0 [&>span]:line-clamp-none [&>span]:[overflow-wrap:anywhere]">
                  <SelectValue placeholder={m['common.composer.selectFrom']()}>
                    {fromEmail}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent className="z-99999 max-w-[calc(100vw-24px)]">
                  {fromOptions.map((alias, index) => (
                    <Fragment key={alias.email}>
                      {/* The user's other mailboxes, after this one's addresses. */}
                      {index > 0 && index === aliases?.length && <SelectSeparator />}
                      <SelectItem value={alias.email}>
                        <span className="block text-sm [overflow-wrap:anywhere]">
                          {alias.email}
                        </span>
                        {alias.name && (
                          <span className="text-muted-foreground block text-xs [overflow-wrap:anywhere]">
                            {alias.name}
                          </span>
                        )}
                      </SelectItem>
                    </Fragment>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          {/* Message Content */}
          <div className="bg-surface outline-hairline/5 dark:bg-raised flex-1 overflow-y-auto border-t px-3 py-3">
            <div
              onClick={() => {
                editor.commands.focus();
              }}
              className={cn(
                `min-h-[200px] w-full`,
                editorClassName,
                aiGeneratedMessage !== null ? 'blur-sm' : '',
              )}
            >
              <EditorContent editor={editor} className="h-full w-full max-w-full overflow-x-auto" />
              <SignatureView html={[signature?.html, organization?.html]} />
            </div>
          </div>

          {forwardedAttachments?.length ? (
            <div className="bg-surface dark:bg-raised flex shrink-0 flex-wrap items-center gap-1.5 px-3 pb-2">
              <span className="text-muted-foreground text-xs">
                {m['common.composer.forwarding']()}
              </span>
              {forwardedAttachments.map((file) => (
                <span
                  key={file.key}
                  title={`${file.filename} · ${formatFileSize(file.size)}`}
                  className="border-hairline flex max-w-[220px] items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs"
                >
                  <Paperclip className="text-muted-foreground h-3 w-3 shrink-0" />
                  <span className="truncate">{file.filename}</span>
                  {onRemoveForwardedAttachment ? (
                    <button
                      type="button"
                      onClick={() => onRemoveForwardedAttachment(file.key)}
                      className="text-muted-foreground hover:text-foreground ml-0.5 shrink-0 rounded-sm"
                      aria-label={m['common.composer.dontForward']({ name: file.filename })}
                    >
                      <XIcon className="h-3 w-3" />
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {/* Bottom Actions */}
      <div
        inert={isSending}
        className="bg-surface outline-hairline/5 dark:bg-raised inline-flex w-full shrink-0 flex-wrap items-end justify-between gap-y-2 self-stretch rounded-b-2xl px-3 py-3"
      >
        <div className="flex flex-col items-start justify-start gap-2">
          {!phone && sendProblem}
          <OptedOutNote
            from={sendFrom}
            emails={[
              ...(toEmails ?? []),
              ...(showCc ? (ccEmails ?? []) : []),
              ...(showBcc ? (bccEmails ?? []) : []),
            ]}
            nameOf={labelFor}
          />
          {toggleToolbar && <Toolbar editor={editor} />}
          <div className="flex flex-wrap items-center justify-start gap-2">
            {!phone && sendButtons}
            <SendingNote fromEmail={fromEmail} />
            <Button
              variant={'secondary'}
              size={'xs'}
              onClick={() => fileInputRef.current?.click()}
              aria-label={m['common.composer.attachFiles']()}
            >
              <Paperclip className="text-muted-foreground h-3.5 w-3.5" />
              <span className="hidden px-0.5 text-sm md:block">
                {m['common.composer.attach']()}
              </span>
            </Button>
            <TemplateButton
              editor={editor}
              subject={subjectInput}
              setSubject={(value) => setValue('subject', value)}
              to={toEmails}
              cc={ccEmails ?? []}
              bcc={bccEmails ?? []}
              setRecipients={(field, val) => setValue(field, val)}
            />
            <Input
              type="file"
              id="attachment-input"
              className="hidden"
              onChange={async (event) => {
                const fileList = event.target.files;
                if (fileList) {
                  await handleAttachment(Array.from(fileList));
                }
              }}
              multiple
              accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt"
              ref={fileInputRef}
              style={{ zIndex: 100 }}
            />
            {attachments && attachments.length > 0 && (
              <Popover modal={true}>
                <PopoverTrigger asChild>
                  <button
                    className="focus-visible:ring-ring border-hairline bg-surface/5 hover:bg-surface/10 flex items-center gap-1.5 rounded-md border px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
                    aria-label={m['common.composer.viewAttached']({ count: attachments.length })}
                  >
                    <Paperclip className="text-muted-foreground h-3.5 w-3.5" />
                    <span className="font-medium">{attachments.length}</span>
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  className="z-100 dark:bg-raised w-[340px] rounded-lg p-0 shadow-lg"
                  align="start"
                  sideOffset={6}
                >
                  <div className="flex flex-col">
                    <div className="border-hairline border-b p-3">
                      <h4 className="text-foreground dark:text-foreground/90 text-sm font-semibold">
                        {m['common.replyCompose.attachments']()}
                      </h4>
                      <p className="text-muted-foreground text-xs">
                        {m['common.composer.fileCount']({ count: attachments.length })}
                      </p>
                    </div>

                    <div className="border-hairline border-b p-3">
                      <ImageCompressionSettings
                        quality={imageQuality}
                        onQualityChange={handleQualityChange}
                        className="border-0 shadow-none"
                      />
                    </div>

                    <div className="max-h-[250px] flex-1 space-y-0.5 overflow-y-auto p-1.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                      {attachments.map((file: File, index: number) => {
                        const nameParts = file.name.split('.');
                        const extension = nameParts.length > 1 ? nameParts.pop() : undefined;
                        const nameWithoutExt = nameParts.join('.');
                        const maxNameLength = 22;
                        const truncatedName =
                          nameWithoutExt.length > maxNameLength
                            ? `${nameWithoutExt.slice(0, maxNameLength)}…`
                            : nameWithoutExt;
                        return (
                          <div
                            key={getAttachmentKey(file)}
                            className="hover:bg-foreground/5 dark:hover:bg-foreground/10 group flex items-center justify-between gap-3 rounded-md px-1.5 py-1.5"
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-3">
                              <div className="bg-raised dark:bg-strong flex h-7 w-7 shrink-0 items-center justify-center rounded">
                                {file.type.startsWith('image/') ? (
                                  <img
                                    src={URL.createObjectURL(file)}
                                    alt={file.name}
                                    className="h-full w-full rounded object-cover"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <span className="text-sm" aria-hidden="true">
                                    {file.type.includes('pdf')
                                      ? '📄'
                                      : file.type.includes('excel') ||
                                          file.type.includes('spreadsheetml')
                                        ? '📊'
                                        : file.type.includes('word') ||
                                            file.type.includes('wordprocessingml')
                                          ? '📝'
                                          : '📎'}
                                  </span>
                                )}
                              </div>
                              <div className="flex min-w-0 flex-1 flex-col">
                                <p
                                  className="text-foreground dark:text-foreground/90 flex items-baseline text-sm"
                                  title={file.name}
                                >
                                  <span className="truncate">{truncatedName}</span>
                                  {extension && (
                                    <span className="text-muted-foreground ml-0.5 shrink-0 text-[10px]">
                                      .{extension}
                                    </span>
                                  )}
                                </p>
                                <p className="text-muted-foreground text-xs">
                                  {formatFileSize(file.size)}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={async (e: React.MouseEvent<HTMLButtonElement>) => {
                                e.preventDefault();
                                e.stopPropagation();
                                try {
                                  await removeAttachment(index);
                                } catch (error) {
                                  console.error('Failed to remove attachment:', error);
                                  toast.error(m['common.composer.removeAttachmentFailed']());
                                }
                              }}
                              className="focus-visible:ring-ring hover:bg-foreground/5 ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-transparent focus-visible:outline-none focus-visible:ring-2"
                              aria-label={m['common.composer.removeAttachment']({
                                name: file.name,
                              })}
                            >
                              <XIcon className="text-muted-foreground hover:text-foreground h-3.5 w-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </PopoverContent>
              </Popover>
            )}
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    tabIndex={-1}
                    variant="secondary"
                    size="xs"
                    aria-pressed={toggleToolbar}
                    aria-label={m['common.composer.formatting']()}
                    onClick={() => setToggleToolbar(!toggleToolbar)}
                    className={cn(toggleToolbar && 'ring-muted-foreground/40 ring-1')}
                  >
                    <Type className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{m['common.composer.formatting']()}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <SignatureMenu
              signatures={
                settings
                  ? signaturesOf(settings.settings, m['pages.settings.signatures.startSaved']())
                  : []
              }
              current={signature?.id}
              organization={organization?.name}
              onPick={(id) => {
                setSignatureId(id);
                setHasUnsavedChanges(true);
              }}
              onEdit={async () => {
                if (await handleClose()) void navigate('/settings/signatures');
              }}
            />
          </div>
        </div>
        <div className="ml-auto flex items-center justify-start gap-2">
          <span
            className="text-muted-foreground hidden text-xs tabular-nums sm:inline"
            aria-live="polite"
          >
            {isSavingDraft
              ? m['common.composer.saving']()
              : lastSavedAt && !hasUnsavedChanges
                ? m['common.composer.draftSaved']()
                : ''}
          </span>
          {onClose ? (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    tabIndex={-1}
                    onClick={requestDiscard}
                    disabled={isLoading}
                    aria-label={m['common.composer.discardDraft']()}
                    className="text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{m['common.composer.discardDraft']()}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ) : null}
          {aiEnabled && (
            <div className="relative">
              <AnimatePresence>
                {aiGeneratedMessage !== null ? (
                  <ContentPreview
                    content={aiGeneratedMessage}
                    onAccept={() => {
                      editor.commands.setContent(
                        {
                          type: 'doc',
                          content: aiGeneratedMessage.split(/\r?\n/).map((line) => {
                            return {
                              type: 'paragraph',
                              content:
                                line.trim().length === 0 ? [] : [{ type: 'text', text: line }],
                            };
                          }),
                        },
                        true,
                      );
                      setAiGeneratedMessage(null);
                    }}
                    onReject={() => {
                      setAiGeneratedMessage(null);
                    }}
                  />
                ) : null}
              </AnimatePresence>
              <Button
                size={'xs'}
                variant={'ghost'}
                className={cn(
                  'border',
                  // Loud only while it's most useful: on a short draft. Once you're writing, step back.
                  messageLength > 0 && messageLength < 60
                    ? 'border-ai/70'
                    : 'text-muted-foreground border-transparent',
                )}
                data-tip="draft"
                aria-label={m['common.composer.generate']()} // the word is hidden on phones
                onClick={async () => {
                  if (!subjectInput.trim()) {
                    await handleGenerateSubject();
                  }
                  setAiGeneratedMessage(null);
                  await handleAiGenerate();
                }}
                disabled={isLoading || aiIsLoading || messageLength < 1}
              >
                <div className="flex items-center justify-center gap-2.5 pl-0.5">
                  <div className="flex h-5 items-center justify-center gap-1 rounded-sm">
                    {aiIsLoading ? (
                      <Loader className="fill-foreground h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="fill-foreground h-3.5 w-3.5" />
                    )}
                  </div>
                  <div className="text-foreground hidden text-center text-sm leading-none md:block">
                    {m['common.composer.generate']()}
                  </div>
                </div>
              </Button>
            </div>
          )}
          {/* <Tooltip>
              <TooltipTrigger asChild>
                <button
                  disabled
                  className="hidden h-7 items-center gap-0.5 overflow-hidden rounded-md bg-surface/5 px-1.5 shadow-sm hover:bg-surface/10 disabled:opacity-50 md:flex"
                >
                  <Smile className="h-3 w-3 fill-muted-foreground" />
                  <span className="px-0.5 text-sm">Casual</span>
                </button>
              </TooltipTrigger>
              <TooltipContent>
                <p>Coming soon...</p>
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  disabled
                  className="flex h-7 items-center gap-0.5 overflow-hidden rounded-md bg-surface/5 px-1.5 shadow-sm hover:bg-surface/10 disabled:opacity-50 md:flex"
                >
                  {messageLength < 50 && <ShortStack className="h-3 w-3 fill-muted-foreground" />}
                  {messageLength >= 50 && messageLength < 200 && (
                    <MediumStack className="h-3 w-3 fill-muted-foreground" />
                  )}
                  {messageLength >= 200 && <LongStack className="h-3 w-3 fill-muted-foreground" />}
                </button>
              </TooltipTrigger>
              <TooltipContent>
                <p>Coming soon...</p>
              </TooltipContent>
            </Tooltip> */}
        </div>
      </div>

      <Dialog open={showLeaveConfirmation} onOpenChange={setShowLeaveConfirmation}>
        <DialogContent showOverlay className="z-99999 sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>{m['common.composer.leave.title']()}</DialogTitle>
            <DialogDescription>{m['common.composer.leave.text']()}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-2">
            <Button variant="outline" onClick={cancelLeave}>
              {m['common.composer.leave.keep']()}
            </Button>
            <Button variant="destructive" onClick={confirmLeave}>
              {m['common.composer.leave.confirm']()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showDiscardConfirmation} onOpenChange={setShowDiscardConfirmation}>
        <DialogContent showOverlay className="z-99999 sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>{m['common.composer.discard.title']()}</DialogTitle>
            <DialogDescription>{m['common.composer.discard.text']()}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-2">
            <Button variant="outline" onClick={() => setShowDiscardConfirmation(false)}>
              {m['common.actions.cancel']()}
            </Button>
            <Button variant="destructive" onClick={() => void discardDraft()}>
              {m['common.composer.discard.confirm']()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!unattachedSend} onOpenChange={() => setUnattachedSend(null)}>
        <DialogContent showOverlay className="z-99999 sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>{m['common.composer.attachmentWarning.title']()}</DialogTitle>
            <DialogDescription>{m['common.composer.attachmentWarning.text']()}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-2">
            <Button variant="outline" onClick={() => setUnattachedSend(null)}>
              {m['common.composer.attachmentWarning.recheck']()}
            </Button>
            <Button
              onClick={() => {
                setUnattachedSend(null);
                void proceedWithSend(unattachedSend?.at);
              }}
            >
              {m['common.composer.attachmentWarning.send']()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const animations = {
  container: {
    initial: { width: 32, opacity: 0 },
    animate: (width: number) => ({
      width: width < 640 ? '200px' : '400px',
      opacity: 1,
      transition: {
        width: { type: 'spring', stiffness: 250, damping: 35 },
        opacity: { duration: 0.4 },
      },
    }),
    exit: {
      width: 32,
      opacity: 0,
      transition: {
        width: { type: 'spring', stiffness: 250, damping: 35 },
        opacity: { duration: 0.4 },
      },
    },
  },
  content: {
    initial: { opacity: 0 },
    animate: { opacity: 1, transition: { delay: 0.15, duration: 0.4 } },
    exit: { opacity: 0, transition: { duration: 0.3 } },
  },
  input: {
    initial: { y: 10, opacity: 0 },
    animate: { y: 0, opacity: 1, transition: { delay: 0.3, duration: 0.4 } },
    exit: { y: 10, opacity: 0, transition: { duration: 0.3 } },
  },
  button: {
    initial: { opacity: 0, scale: 0.8 },
    animate: { opacity: 1, scale: 1, transition: { delay: 0.4, duration: 0.3 } },
    exit: { opacity: 0, scale: 0.8, transition: { duration: 0.2 } },
  },
  card: {
    initial: { opacity: 0, y: 10, scale: 0.95 },
    animate: { opacity: 1, y: -10, scale: 1, transition: { duration: 0.3 } },
    exit: { opacity: 0, y: 10, scale: 0.95, transition: { duration: 0.2 } },
  },
};

const ContentPreview = ({
  content,
  onAccept,
  onReject,
}: {
  content: string;
  onAccept?: (value: string) => void | Promise<void>;
  onReject?: () => void | Promise<void>;
}) => (
  <motion.div
    variants={animations.card}
    initial="initial"
    animate="animate"
    exit="exit"
    className="dark:bg-subtleBlack bg-surface absolute bottom-full right-0 z-30 z-50 w-[400px] overflow-hidden rounded-xl border p-1 shadow-md"
  >
    <div
      className="max-h-60 min-h-[150px] overflow-auto rounded-md p-1 text-sm"
      style={{
        scrollbarGutter: 'stable',
      }}
    >
      {
        <TextEffect
          per="char"
          preset="blur"
          as="div"
          className="whitespace-pre-wrap"
          speedReveal={3}
        >
          {content}
        </TextEffect>
      }
    </div>
    <div className="flex justify-end gap-2 p-2">
      <button
        className="bg-destructive hover:bg-destructive/90 flex h-7 items-center gap-0.5 overflow-hidden rounded-md border px-1.5 text-sm shadow-sm dark:border-none"
        onClick={async () => {
          if (onReject) {
            await onReject();
          }
        }}
      >
        <div className="flex h-5 items-center justify-center gap-1 rounded-sm">
          <XIcon className="h-3.5 w-3.5" />
        </div>
        <span>{m['common.composer.reject']()}</span>
      </button>
      <button
        className="bg-success hover:bg-success/90 flex h-7 items-center gap-0.5 overflow-hidden rounded-md border px-1.5 text-sm shadow-sm dark:border-none"
        onClick={async () => {
          if (onAccept) {
            await onAccept(content);
          }
        }}
      >
        <div className="flex h-5 items-center justify-center gap-1 rounded-sm">
          <Check className="h-3.5 w-3.5" />
        </div>
        <span>{m['common.composer.accept']()}</span>
      </button>
    </div>
  </motion.div>
);
