import memoryConfig from './memory/memory.json';
import { outboxConfig } from './outbox-config';
import { z } from 'zod';

/** The part of a new address before the @. */
export const localPartSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/, 'Invalid address');

/** The owner's sign-in name as an address on their domain ("Ann.Lee+x@gmail.com" -> "ann.lee"). */
export const localPartOf = (email: string) =>
  email
    .split('@')[0]!
    .split('+')[0]!
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/^[._-]+|[._-]+$/g, '') || 'hello';

/** A domain name, lowercased. */
export const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Invalid domain');

export const serializedFileSchema = z.object({
  name: z.string(),
  type: z.string(),
  size: z.number(),
  lastModified: z.number(),
  base64: z.string(),
});

export const deserializeFiles = async (serializedFiles: z.infer<typeof serializedFileSchema>[]) => {
  return await Promise.all(
    serializedFiles.map((data) => {
      const file = Buffer.from(data.base64, 'base64');
      const blob = new Blob([file], { type: data.type });
      const newFile = new File([blob], data.name, {
        type: data.type,
        lastModified: data.lastModified,
      });
      return newFile;
    }),
  );
};

const signatureIdSchema = z.string().min(1).max(40);

export const createDraftData = z.object({
  to: z.string(),
  cc: z.string().optional(),
  bcc: z.string().optional(),
  subject: z.string(),
  message: z.string(),
  attachments: z.array(serializedFileSchema).optional(),
  id: z.string().nullable(),
  threadId: z.string().nullable(),
  fromEmail: z.string().nullable(),
  // Threading for reply drafts, so the draft is a real reply (and can be matched back to the
  // message it answers when the thread is reopened).
  inReplyTo: z.string().optional(),
  references: z.string().optional(),
  replyToMessageId: z.string().optional(),
  isForward: z.boolean().optional(),
  /** The signature chosen for it; null is none, missing is the mailbox's pick. */
  signatureId: signatureIdSchema.nullable().optional(),
  /** Set by the server's automatic drafting; never by the client. */
  isZeroSuggestion: z.boolean().optional(),
});

export type CreateDraftData = z.infer<typeof createDraftData>;

export const mailCategorySchema = z.object({
  id: z.enum(['Important', 'All Mail', 'Personal', 'Promotions', 'Updates', 'Unread']),
  name: z.string(),
  searchValue: z.string(),
  order: z.number().int(),
  icon: z.string().optional(),
  isDefault: z.boolean().optional().default(false),
});

export type MailCategory = z.infer<typeof mailCategorySchema>;

export const defaultMailCategories: MailCategory[] = [
  {
    id: 'Important',
    name: 'Important',
    searchValue: 'is:important NOT is:sent NOT is:draft',
    order: 0,
    icon: 'Lightning',
    isDefault: false,
  },
  {
    id: 'All Mail',
    name: 'All Mail',
    searchValue: 'NOT is:draft (is:inbox OR (is:sent AND to:me))',
    order: 1,
    icon: 'Mail',
    isDefault: true,
  },
  {
    id: 'Personal',
    name: 'Personal',
    searchValue: 'is:personal NOT is:sent NOT is:draft',
    order: 2,
    icon: 'User',
    isDefault: false,
  },
  {
    id: 'Promotions',
    name: 'Promotions',
    searchValue: 'is:promotions NOT is:sent NOT is:draft',
    order: 3,
    icon: 'Tag',
    isDefault: false,
  },
  {
    id: 'Updates',
    name: 'Updates',
    searchValue: 'is:updates NOT is:sent NOT is:draft',
    order: 4,
    icon: 'Bell',
    isDefault: false,
  },
  {
    id: 'Unread',
    name: 'Unread',
    searchValue: 'is:unread NOT is:sent NOT is:draft',
    order: 5,
    icon: 'ScanEye',
    isDefault: false,
  },
];

const categoriesSchema = z.array(mailCategorySchema).superRefine((cats, ctx) => {
  const orders = cats.map((c) => c.order);
  if (new Set(orders).size !== orders.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Each mail category must have a unique order number',
    });
  }

  const defaultCount = cats.filter((c) => c.isDefault).length;
  if (defaultCount !== 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Exactly one mail category must be set as default',
    });
  }
});

export const aiLabelSchema = z.object({
  name: z.string().trim().min(1).max(60),
  usecase: z.string().trim().max(300),
});

export const MAX_AI_LABELS = 32;

/** Background AI on new mail (Pro). Summaries also gate on-open summaries. */
/**
 * When the AI draws lasting facts from a thread: never, only when the user asks (a button), or on
 * its own for threads the user works with.
 */
export const memoryFactsMode = z.enum(['off', 'button', 'proactive']);
const defaultMemoryFacts = memoryFactsMode.parse(memoryConfig.factsDefaultMode);

export const aiSettingsSchema = z.object({
  /**
   * Master switch. When true every AI feature is off for the user (chat, compose,
   * search, summaries, background workflows, MCP, voice), regardless of the
   * per-feature toggles below, which are kept so re-enabling restores them.
   */
  disabled: z.boolean().default(false),
  summaries: z.boolean().default(true),
  autoLabels: z.boolean().default(true),
  replyDrafts: z.boolean().default(false),
  memoryFacts: memoryFactsMode.default(defaultMemoryFacts),
  /** Labels auto-labeling chooses from. Absent means topics learned from the inbox. */
  labels: z
    .array(aiLabelSchema)
    .max(MAX_AI_LABELS)
    .refine(
      (labels) => new Set(labels.map((l) => l.name.toLowerCase())).size === labels.length,
      'Label names must be unique',
    )
    .optional(),
});

export type AiSettings = z.infer<typeof aiSettingsSchema>;

export const defaultAiSettings: AiSettings = {
  disabled: false,
  summaries: true,
  autoLabels: true,
  replyDrafts: false,
  memoryFacts: defaultMemoryFacts,
};

/** A colour as "#rrggbb", lowercase. */
export const hexColour = z.string().regex(/^#[0-9a-f]{6}$/);

/** The brand colours the app is made from: main, and an optional accent. */
export const themeSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  colours: z
    .array(hexColour)
    .min(1)
    // Older rows also saved a paper colour that nothing reads: it is dropped, not refused.
    .transform(([main, accent]): [string] | [string, string] =>
      accent ? [main!, accent] : [main!],
    ),
});

// shortcut: images sit inside the signature, so inside the settings row; move them to storage if
// people need more or larger ones.
export const signatureBodySchema = z.string().max(200_000);

/** As it arrives, before it is cleaned: cleaning removes markup, but writes & as &amp;. */
export const rawSignatureSchema = z.string().max(400_000);

export const signatureSchema = z.object({
  id: signatureIdSchema,
  name: z.string().trim().min(1).max(60),
  html: signatureBodySchema,
});

export type Signature = z.infer<typeof signatureSchema>;

export const MAX_SIGNATURES = 10;

/** All of them together: they are read with the settings on every page and every send. */
const MAX_SIGNATURES_HTML = 500_000;

export const signaturesSchema = z
  .array(signatureSchema)
  .max(MAX_SIGNATURES)
  .refine((all) => new Set(all.map((s) => s.id)).size === all.length, 'Ids must be unique')
  .refine(
    (all) => all.reduce((size, s) => size + s.html.length, 0) <= MAX_SIGNATURES_HTML,
    'Too large',
  );

const signaturePick = signatureIdSchema.nullable().optional();

export const userSettingsSchema = z.object({
  language: z.string(),
  timezone: z.string(),
  externalImages: z.boolean(),
  customPrompt: z.string().default(''),
  isOnboarded: z.boolean().optional(),
  trustedSenders: z.string().array().optional(),
  colorTheme: z.enum(['light', 'dark', 'system']).default('system'),
  /** The theme the app wears; none is the neutral default. */
  theme: themeSchema
    // null clears a saved theme back to the neutral default (save merges, so undefined keeps it).
    .nullish(),
  categories: categoriesSchema.optional(),
  defaultEmailAlias: z.string().optional(),
  imageCompression: z.enum(['low', 'medium', 'original']).default('medium'),
  autoRead: z.boolean().default(true),
  animations: z.boolean().default(false),
  // Mail screen layout: 'sidebar' (folders on the left, like Gmail) or 'minimal' (top bar only).
  mailLayout: z.enum(['sidebar', 'minimal']).default('sidebar'),
  // Threads pinned to the top of the inbox. shortcut: per user, not per mailbox; ids rarely collide.
  pinnedThreadIds: z.string().array().max(500).default([]),
  /** How long a sent email can be undone; a choice config no longer offers falls back. */
  undoSeconds: z
    .number()
    .refine((seconds) => outboxConfig.undoSeconds.includes(seconds))
    .catch(outboxConfig.defaultUndoSeconds)
    .default(outboxConfig.defaultUndoSeconds),
  // Home screen (no email open): quieted to an empty pane.
  homeQuiet: z.boolean().default(false),
  ai: aiSettingsSchema.default(defaultAiSettings),
  /** The person's signatures (lib/signature); until they save here, the sign-up one below is used. */
  signatures: signaturesSchema.optional(),
  /** By mailbox: the signature on new emails and on replies. null is none, missing is the first. */
  signaturePicks: z
    .record(z.string().max(64), z.object({ new: signaturePick, reply: signaturePick }))
    .refine((picks) => Object.keys(picks).length <= 200, 'Too many mailboxes')
    .optional(),
  /** The signature made at sign-up: its lines, and a logo under them. */
  signature: z
    .object({
      lines: z.array(z.string().max(200)).max(6),
      logo: z.string().url().startsWith('https://').max(2000).optional(),
    })
    .optional(),
  // Sign-up flow progress, per user so another device resumes.
  // shortcut: what the user confirmed about the business lives here, per user, until a business-level store exists.
  onboarding: z
    .object({
      step: z.string().max(40),
      website: z.string().max(253).optional(),
      domain: domainSchema.optional(),
      /** The address picked for `domain`; the domain.live webhook opens it. */
      localPart: localPartSchema.optional(),
      /** The mailbox steps of the mail types chosen at signup (mailTypes.list `step`). */
      mailboxSteps: z.array(z.string().max(40)).max(10).optional(),
      displayName: z.string().max(200).optional(),
      /** The AI step was answered, so its switch shows the saved setting, not config's start. */
      aiChosen: z.boolean().optional(),
      business: z
        .object({
          name: z.string().max(200),
          about: z.string().max(500),
          phone: z.string().max(200),
          address: z.string().max(200),
          title: z.string().max(200),
        })
        .partial()
        .optional(),
      /** The website could not be read, so the flow asks about the business instead. */
      unread: z.boolean().optional(),
      /** What the website reader found, shown for checking; nothing in it is used until confirmed. */
      found: z
        .object({
          facts: z
            .array(
              z.object({
                field: z.string().max(40),
                value: z.string().max(200),
                from: z.string().max(200).nullable(),
              }),
            )
            .max(10),
          described: z
            .array(
              z.object({
                part: z.string().max(40),
                text: z.string().max(300),
                quote: z.string().max(300),
                from: z.string().max(200).nullable(),
              }),
            )
            .max(5),
          colours: z.array(hexColour).max(3),
          logo: z.string().url().max(2000).optional(),
        })
        .optional(),
      done: z.boolean().optional(),
      /** The pending mailbox was opened at sign-up, before the domain was live. */
      pending: z.boolean().optional(),
      /** Getting-started items the user finished or skipped. */
      tried: z.array(z.string().max(40)).max(40).optional(),
      /** The getting-started checklist is off the home screen (still in Settings). */
      checklistHidden: z.boolean().optional(),
      /** The "your address is live" note was closed. */
      liveSeen: z.boolean().optional(),
    })
    .optional(),
});

export type UserSettings = z.infer<typeof userSettingsSchema>;

/** Each field of `stored` through its schema; one that fails takes the default and is named. */
function readFields(shape: z.ZodRawShape, stored: unknown, defaults: object) {
  const row = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  const badFields: string[] = [];
  const data = Object.fromEntries(
    Object.entries(shape).map(([key, field]) => {
      const parsed = z.safeParse(field, row[key]);
      if (parsed.success) return [key, parsed.data];
      badFields.push(key);
      return [key, (defaults as Record<string, unknown>)[key]];
    }),
  );
  return { data, badFields };
}

/** The stored `ai` block, field by field. An unreadable master switch reads as AI off. */
export function readAiSettings(stored: unknown): AiSettings {
  const { data, badFields } = readFields(aiSettingsSchema.shape, stored, defaultAiSettings);
  return { ...data, ...(badFields.includes('disabled') && { disabled: true }) } as AiSettings;
}

/**
 * Stored settings for reading, field by field: a field that fails its schema reads as its
 * default and is named in `badFields`. Reading never rewrites the stored row.
 */
export function readUserSettings(stored: unknown) {
  const { data, badFields } = readFields(userSettingsSchema.shape, stored, defaultUserSettings);
  const ai = readAiSettings((stored as { ai?: unknown } | null | undefined)?.ai);
  return { settings: { ...data, ai } as UserSettings, badFields };
}

type SettingsPatchShape = {
  [K in keyof typeof userSettingsSchema.shape]: z.ZodOptional<
    (typeof userSettingsSchema.shape)[K] extends z.ZodDefault<infer Inner>
      ? Inner
      : (typeof userSettingsSchema.shape)[K]
  >;
};
/** A save: only the keys sent. Zod 4 fills defaults even under .partial(), which reset unsent settings. */
export const userSettingsPatchSchema = z.object(
  Object.fromEntries(
    Object.entries(userSettingsSchema.shape).map(([key, field]) => [
      key,
      (field instanceof z.ZodDefault ? field.unwrap() : field).optional(),
    ]),
  ) as SettingsPatchShape,
);

export const defaultUserSettings: UserSettings = {
  language: 'en',
  /** '' is Device time: dates follow the browser's timezone. */
  timezone: '',
  externalImages: true,
  customPrompt: '',
  trustedSenders: [],
  isOnboarded: false,
  colorTheme: 'system',
  autoRead: true,
  defaultEmailAlias: '',
  categories: defaultMailCategories,
  imageCompression: 'medium',
  animations: false,
  mailLayout: 'sidebar',
  pinnedThreadIds: [],
  undoSeconds: outboxConfig.defaultUndoSeconds,
  homeQuiet: false,
  ai: defaultAiSettings,
};
