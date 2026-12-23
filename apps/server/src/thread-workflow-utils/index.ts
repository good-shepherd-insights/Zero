import type { IGetThreadResponse } from '../lib/driver/types';
import { composeEmail } from '../trpc/routes/ai/compose';
import { ownAddresses } from './workflow-utils';
import type { AiScope } from '../lib/ai/scope';
import { type ParsedMessage } from '../types';
import { logError } from '../lib/log-error';
import { connection } from '../db/schema';

const shouldGenerateDraft = async (
  thread: IGetThreadResponse,
  foundConnection: typeof connection.$inferSelect,
): Promise<boolean> => {
  if (!thread.messages || thread.messages.length === 0) {
    console.log('[SHOULD_GENERATE_DRAFT] No messages in thread');
    return false;
  }

  const latestMessage = thread.messages[thread.messages.length - 1];

  const senderEmail = latestMessage.sender?.email?.toLowerCase() || '';
  const subject = latestMessage.subject?.toLowerCase() || '';
  const decodedBody = latestMessage.decodedBody?.toLowerCase() || '';

  const automatedEmailRegex = /(no-?reply|donotreply|do-not-reply|^mailer-daemon@)/;
  const automatedSubjectRegex = /(newsletter|unsubscribe|notification)/;
  const automatedBodyRegex = /(do not reply|this is an automated)/;

  if (
    automatedEmailRegex.test(senderEmail) ||
    automatedSubjectRegex.test(subject) ||
    automatedBodyRegex.test(decodedBody)
  ) {
    console.log(
      '[SHOULD_GENERATE_DRAFT] Message is likely automated or not actionable, skipping draft',
    );
    return false;
  }

  if (latestMessage.receivedOn) {
    const messageDate = new Date(latestMessage.receivedOn);
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    if (messageDate < sevenDaysAgo) {
      console.log('[SHOULD_GENERATE_DRAFT] Latest message is older than 7 days, skipping draft');
      return false;
    }
  }

  if (thread.isLatestDraft) {
    console.log('[SHOULD_GENERATE_DRAFT] Draft already exists in thread, skipping draft');
    return false;
  }

  // Last: it can take a call to the mail provider.
  const own = await ownAddresses(foundConnection);
  if (own.has(latestMessage.sender?.email?.toLowerCase() ?? '')) {
    console.log('[SHOULD_GENERATE_DRAFT] Latest message is from user, skipping draft');
    return false;
  }

  console.log('[SHOULD_GENERATE_DRAFT] Draft should be generated for this thread');
  return true;
};

const analyzeEmailIntent = (message: ParsedMessage) => {
  const content = (message.decodedBody || message.body || '').toLowerCase();
  const subject = (message.subject || '').toLowerCase();

  return {
    isQuestion:
      /\?/.test(content) ||
      /\b(what|when|where|how|why|can you|could you|would you)\b/.test(content),
    isRequest: /\b(please|request|need|require|can you|could you|would you mind)\b/.test(content),
    isMeeting: /\b(meeting|schedule|calendar|appointment|call|zoom|teams|meet)\b/.test(
      content + ' ' + subject,
    ),
    isUrgent: /\b(urgent|asap|immediate|priority|rush)\b/.test(content + ' ' + subject),
  };
};

const generateAutomaticDraft = async (
  scope: AiScope,
  thread: IGetThreadResponse,
  foundConnection: typeof connection.$inferSelect,
): Promise<string | null> => {
  try {
    const latestMessage = thread.messages[thread.messages.length - 1];

    const emailAnalysis = analyzeEmailIntent(latestMessage);

    let prompt = 'Generate a professional and contextually appropriate reply to this email thread.';

    if (emailAnalysis.isQuestion) {
      prompt =
        'This email contains questions. Generate a helpful response that addresses the questions asked. Be thorough but concise.';
    } else if (emailAnalysis.isRequest) {
      prompt =
        'This email contains a request. Generate a response that acknowledges the request and provides next steps or asks for clarification if needed.';
    } else if (emailAnalysis.isMeeting) {
      prompt =
        'This email is about scheduling or meetings. Generate an appropriate response about availability, meeting coordination, or confirmation.';
    } else if (emailAnalysis.isUrgent) {
      prompt =
        'This email appears urgent. Generate a prompt acknowledgment response that addresses the urgency and provides next steps.';
    }

    const threadMessages = thread.messages.map((message) => ({
      from: message.sender?.name || message.sender?.email || 'Unknown',
      to: message.to?.map((r) => r.name || r.email) || [],
      cc: message.cc?.map((r) => r.name || r.email) || [],
      subject: message.subject || '',
      body: message.decodedBody || message.body || '',
    }));

    const draftContent = await composeEmail({
      prompt,
      threadMessages,
      username: foundConnection.name || foundConnection.email || 'User',
      scope,
    });

    return draftContent;
  } catch (error) {
    logError('generate automatic draft', error, undefined, {
      id: scope.connectionId,
      org: scope.orgId,
    });
    return null;
  }
};

export { analyzeEmailIntent, generateAutomaticDraft, shouldGenerateDraft };
