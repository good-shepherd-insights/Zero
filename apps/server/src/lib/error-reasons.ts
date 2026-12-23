import { TRPCError } from '@trpc/server';

type Code = ConstructorParameters<typeof TRPCError>[0]['code'];

/**
 * Every refusal the app explains to the user, with its tRPC code. The server sends the reason, never
 * prose: the client shows `errors.<reason>` from apps/mail/messages in the user's language.
 */
const ERROR_REASONS = {
  unexpected: 'INTERNAL_SERVER_ERROR',
  rateLimited: 'TOO_MANY_REQUESTS',
  requestUnidentified: 'BAD_REQUEST',
  connectionUnavailable: 'BAD_REQUEST',
  connectionExpired: 'UNAUTHORIZED',
  scopesMissing: 'BAD_REQUEST',
  aiDisabled: 'FORBIDDEN',
  aiFailed: 'SERVICE_UNAVAILABLE',
  webSearchOff: 'PRECONDITION_FAILED',
  mailboxNotFound: 'NOT_FOUND',
  openMailboxGone: 'NOT_FOUND',
  contactIsColleague: 'CONFLICT',
  mailboxLimit: 'FORBIDDEN',
  receivedLimit: 'FORBIDDEN',
  mailboxLacksFeature: 'FORBIDDEN',
  photoRefused: 'BAD_REQUEST',
  ruleUnsupported: 'BAD_REQUEST',
  notThisMailbox: 'NOT_FOUND',
  ownersAndAdminsOnly: 'FORBIDDEN',
  pacingRulesFull: 'FORBIDDEN',
  providerRefused: 'BAD_REQUEST',
  outboxFull: 'FORBIDDEN',
  outboxTooLarge: 'FORBIDDEN',
  emailTooLarge: 'PAYLOAD_TOO_LARGE',
  emailWaiting: 'CONFLICT',
  emailInDrafts: 'CONFLICT',
  draftGone: 'CONFLICT',
  heldEmailNotFound: 'NOT_FOUND',
  dayLimit: 'FORBIDDEN',
  monthLimit: 'FORBIDDEN',
  noPostalAddress: 'PRECONDITION_FAILED',
  optedOut: 'FORBIDDEN',
  waitedTooLong: 'FORBIDDEN',
  alreadySent: 'CONFLICT',
  partly: 'CONFLICT',
  partlyUnclear: 'CONFLICT',
  scheduleOutOfRange: 'BAD_REQUEST',
  scheduleInPast: 'BAD_REQUEST',
  scheduleOutsideOnly: 'BAD_REQUEST',
  sendingPaused: 'FORBIDDEN',
  forwardAttachmentsMissing: 'PRECONDITION_FAILED',
  signaturesUnavailable: 'SERVICE_UNAVAILABLE',
  signingFailed: 'INTERNAL_SERVER_ERROR',
  signaturesTooLarge: 'PAYLOAD_TOO_LARGE',
  invalidEmailAddress: 'BAD_REQUEST',
  addressTaken: 'CONFLICT',
  addressOnMailbox: 'CONFLICT',
  addressAlreadyYours: 'CONFLICT',
  addressOnOtherProvider: 'CONFLICT',
  addressLimit: 'FORBIDDEN',
  addressNotFound: 'NOT_FOUND',
  oneAddressOnly: 'PRECONDITION_FAILED',
  domainOwnedElsewhere: 'FORBIDDEN',
  domainSetupUnavailable: 'PRECONDITION_FAILED',
  domainNotLive: 'PRECONDITION_FAILED',
  domainNotBusiness: 'BAD_REQUEST',
  notAiInbxDomain: 'BAD_REQUEST',
  notDomainMember: 'FORBIDDEN',
  templateNameTooLong: 'BAD_REQUEST',
  templateSubjectTooLong: 'BAD_REQUEST',
  templateBodyTooLong: 'BAD_REQUEST',
  templateNameTaken: 'BAD_REQUEST',
  labelNameTaken: 'BAD_REQUEST',
  labelOnTooMany: 'FORBIDDEN',
  imapDisabled: 'FORBIDDEN',
  imapLoginFailed: 'UNAUTHORIZED',
  smtpLoginFailed: 'UNAUTHORIZED',
  imapConnectionFailed: 'BAD_REQUEST',
  smtpConnectionFailed: 'BAD_REQUEST',
  accountRefused: 'BAD_REQUEST',
  ownerOnlyChangesAdmin: 'FORBIDDEN',
  cannotRemoveSelf: 'BAD_REQUEST',
  businessNeedsAdmin: 'CONFLICT',
  businessKeepsMailbox: 'FORBIDDEN',
  heirHasAddress: 'CONFLICT',
  accountKept: 'CONFLICT',
  planStillRenews: 'CONFLICT',
  billingDown: 'SERVICE_UNAVAILABLE',
  billingSignIn: 'UNAUTHORIZED',
  billingOwnerOnly: 'FORBIDDEN',
  billingFailed: 'SERVICE_UNAVAILABLE',
  inviteNeedsCurrentAddress: 'BAD_REQUEST',
  inviteFromOwnAddress: 'PRECONDITION_FAILED',
  inviteGone: 'NOT_FOUND',
  inviteAddressRegistered: 'CONFLICT',
  inviteEmailHasAccount: 'CONFLICT',
  passwordRejected: 'BAD_REQUEST',
  passwordRequired: 'BAD_REQUEST',
  notInBusiness: 'FORBIDDEN',
  memoryAppOnly: 'FORBIDDEN',
  memoryFull: 'FORBIDDEN',
  memoryFactByUser: 'FORBIDDEN',
  websiteUnreadable: 'BAD_REQUEST',
  unsubscribeLinkBroken: 'NOT_FOUND',
} as const satisfies Record<string, Code>;

export type ErrorReason = keyof typeof ERROR_REASONS;

/** The values a reason's text shows, by reason; a reason not listed shows none. */
type ReasonParams = {
  /** For opening it again: who has it, and the draft that holds it for the others. */
  partly: { reached: string[]; draftId: string | null };
  partlyUnclear: { reached: string[]; draftId: string | null };
  scheduleOutOfRange: { days: number };
  outboxFull: { max: number };
  photoRefused: { max: number };
  /** `mailbox` is `address` itself when that is its main one. */
  addressOnMailbox: { address: string; mailbox: string };
  inviteFromOwnAddress: { domain: string };
  templateNameTaken: { name: string };
  labelNameTaken: { name: string };
  labelOnTooMany: { name: string; max: number };
  templateNameTooLong: { max: number };
  templateSubjectTooLong: { max: number };
  templateBodyTooLong: { max: number };
  memoryFull: { max: number };
};
type NoParams = Record<string, never>;
export type ParamsOf<R extends ErrorReason> = R extends keyof ReasonParams
  ? ReasonParams[R]
  : NoParams;

type Options = { code?: Code; detail?: string; cause?: unknown };

/**
 * A refusal the client explains, with the values its text shows (required for a reason that has
 * them). `detail` is another system's own text (a mail server's reply), shown untranslated after
 * it; `code` overrides the reason's when that system's status decides it.
 */
export class ReasonError<R extends ErrorReason = ErrorReason> extends TRPCError {
  readonly reason: R;
  readonly params?: ParamsOf<R>;
  readonly detail?: string;
  constructor(
    reason: R,
    ...[options = {}]: ParamsOf<R> extends NoParams
      ? [Options?]
      : [Options & { params: ParamsOf<R> }]
  ) {
    super({ code: options.code ?? ERROR_REASONS[reason], message: reason, cause: options.cause });
    this.reason = reason;
    if ('params' in options) this.params = options.params;
    this.detail = options.detail;
  }
}

// A bare `instanceof` on the generic class would narrow to ReasonError<any>.
export const isReasonError = (error: unknown): error is ReasonError => error instanceof ReasonError;

/** What a failed call tells the client; an unexpected error's message can carry internals. */
export const errorShapeOf = (error: TRPCError, message: string) => {
  if (isReasonError(error)) {
    const { reason, params = {}, detail } = error;
    return { message: reason, reason, params, detail };
  }
  const reason: ErrorReason | undefined =
    error.code === 'INTERNAL_SERVER_ERROR' ? 'unexpected' : undefined;
  return { message: reason ?? message, reason, params: {}, detail: undefined };
};
