import type { AppRouter, ErrorReason, ParamsOf } from '@zero/server/trpc';
import { isTRPCClientError } from '@trpc/client';
import { brand } from '@zero/server/brand';
import { m } from '../paraglide/messages';

/** Each server reason's text; a reason missing here, or with the wrong values, fails typecheck. */
const TEXT: { [R in ErrorReason]: (params: ParamsOf<R>) => string } = {
  unexpected: m['errors.unexpected'],
  rateLimited: m['errors.rateLimited'],
  requestUnidentified: m['errors.requestUnidentified'],
  connectionUnavailable: m['errors.connectionUnavailable'],
  connectionExpired: m['errors.connectionExpired'],
  scopesMissing: m['errors.scopesMissing'],
  aiDisabled: m['errors.aiDisabled'],
  aiFailed: m['errors.aiFailed'],
  webSearchOff: m['errors.webSearchOff'],
  mailboxNotFound: m['errors.mailboxNotFound'],
  openMailboxGone: m['errors.openMailboxGone'],
  contactIsColleague: m['errors.contactIsColleague'],
  mailboxLimit: m['errors.mailboxLimit'],
  receivedLimit: m['errors.receivedLimit'],
  mailboxLacksFeature: m['errors.mailboxLacksFeature'],
  photoRefused: m['errors.photoRefused'],
  ruleUnsupported: m['errors.ruleUnsupported'],
  notThisMailbox: m['errors.notThisMailbox'],
  ownersAndAdminsOnly: m['errors.ownersAndAdminsOnly'],
  pacingRulesFull: m['errors.pacingRulesFull'],
  providerRefused: m['errors.providerRefused'],
  outboxFull: m['errors.outboxFull'],
  outboxTooLarge: m['errors.outboxTooLarge'],
  emailTooLarge: m['errors.emailTooLarge'],
  emailWaiting: m['errors.emailWaiting'],
  emailInDrafts: m['errors.emailInDrafts'],
  draftGone: m['errors.draftGone'],
  heldEmailNotFound: m['errors.heldEmailNotFound'],
  dayLimit: m['errors.dayLimit'],
  monthLimit: m['errors.monthLimit'],
  noPostalAddress: m['errors.noPostalAddress'],
  optedOut: m['errors.optedOut'],
  waitedTooLong: () => m['outbox.notSent']({ reason: m['outbox.reasonWaitedTooLong']() }),
  alreadySent: m['errors.alreadySent'],
  partly: () => m['outbox.partly'](),
  partlyUnclear: () => m['outbox.partlyUnclear'](),
  scheduleOutOfRange: m['errors.scheduleOutOfRange'],
  scheduleInPast: m['errors.scheduleInPast'],
  scheduleOutsideOnly: m['errors.scheduleOutsideOnly'],
  sendingPaused: m['pausedSending.title'],
  forwardAttachmentsMissing: m['errors.forwardAttachmentsMissing'],
  signaturesUnavailable: m['errors.signaturesUnavailable'],
  signingFailed: m['errors.signingFailed'],
  signaturesTooLarge: m['errors.signaturesTooLarge'],
  invalidEmailAddress: m['errors.invalidEmailAddress'],
  addressTaken: m['errors.addressTaken'],
  addressOnMailbox: (params) =>
    params.address === params.mailbox
      ? m['errors.addressIsMailbox'](params)
      : m['errors.addressOnMailbox'](params),
  addressAlreadyYours: m['errors.addressAlreadyYours'],
  addressOnOtherProvider: m['errors.addressOnOtherProvider'],
  addressLimit: m['errors.addressLimit'],
  addressNotFound: m['errors.addressNotFound'],
  oneAddressOnly: m['errors.oneAddressOnly'],
  domainOwnedElsewhere: m['errors.domainOwnedElsewhere'],
  domainSetupUnavailable: m['errors.domainSetupUnavailable'],
  domainNotLive: m['errors.domainNotLive'],
  domainNotBusiness: m['errors.domainNotBusiness'],
  notAiInbxDomain: m['errors.notAiInbxDomain'],
  notDomainMember: m['errors.notDomainMember'],
  templateNameTooLong: m['errors.templateNameTooLong'],
  templateSubjectTooLong: m['errors.templateSubjectTooLong'],
  templateBodyTooLong: m['errors.templateBodyTooLong'],
  templateNameTaken: m['errors.templateNameTaken'],
  labelNameTaken: m['errors.labelNameTaken'],
  labelOnTooMany: ({ name, max }) =>
    m['errors.labelOnTooMany']({ name, max: max.toLocaleString() }),
  imapDisabled: m['errors.imapDisabled'],
  imapLoginFailed: m['errors.imapLoginFailed'],
  smtpLoginFailed: m['errors.smtpLoginFailed'],
  imapConnectionFailed: m['errors.imapConnectionFailed'],
  smtpConnectionFailed: m['errors.smtpConnectionFailed'],
  accountRefused: m['errors.accountRefused'],
  ownerOnlyChangesAdmin: m['errors.ownerOnlyChangesAdmin'],
  cannotRemoveSelf: m['errors.cannotRemoveSelf'],
  businessNeedsAdmin: m['errors.businessNeedsAdmin'],
  businessKeepsMailbox: m['errors.businessKeepsMailbox'],
  heirHasAddress: m['errors.heirHasAddress'],
  accountKept: m['errors.accountKept'],
  planStillRenews: m['errors.planStillRenews'],
  billingDown: m['errors.billingDown'],
  billingSignIn: m['errors.billingSignIn'],
  billingOwnerOnly: m['errors.billingOwnerOnly'],
  billingFailed: m['errors.billingFailed'],
  inviteNeedsCurrentAddress: m['errors.inviteNeedsCurrentAddress'],
  inviteFromOwnAddress: m['errors.inviteFromOwnAddress'],
  inviteGone: m['errors.inviteGone'],
  inviteAddressRegistered: m['errors.inviteAddressRegistered'],
  inviteEmailHasAccount: () => m['errors.inviteEmailHasAccount']({ brand: brand.name }),
  passwordRejected: m['errors.passwordRejected'],
  passwordRequired: m['errors.passwordRequired'],
  notInBusiness: m['errors.notInBusiness'],
  memoryFull: m['errors.memoryFull'],
  memoryFactByUser: m['errors.memoryFactByUser'],
  websiteUnreadable: m['errors.websiteUnreadable'],
  unsubscribeLinkBroken: m['errors.unsubscribeLinkBroken'],
  memoryAppOnly: m['errors.memoryAppOnly'],
};

const say = <R extends ErrorReason>(reason: R, params: ParamsOf<R>) => TEXT[reason](params);

/** A reason the AI chat stream sent as its error text; `unexpected` for any other text. */
export const chatErrorText = (text: string) =>
  text === 'aiDisabled' || text === 'aiFailed' || text === 'rateLimited'
    ? say(text, {})
    : m['errors.unexpected']();

/**
 * A failed call, in the user's language: the server's reason with the values it shows, and another
 * system's own detail after it; `fallback` when the error carries no reason.
 */
export const errorText = (error: unknown, fallback = m['errors.unexpected']()) => {
  const data = isTRPCClientError<AppRouter>(error) ? error.data : undefined;
  // A newer server may give a reason this build has no text for.
  if (!data?.reason || !Object.hasOwn(TEXT, data.reason)) return fallback;
  const text = say(data.reason, data.params);
  return data.detail ? `${text}: ${data.detail}` : text;
};

/** Whether the server refused what was asked, so asking the same again can't work. */
export const isRefusal = (error: unknown) => {
  const status = isTRPCClientError<AppRouter>(error) ? error.data?.httpStatus : undefined;
  return !!status && status >= 400 && status < 500 && ![401, 408, 429].includes(status);
};
