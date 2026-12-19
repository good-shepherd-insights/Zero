import { appendSecurePrompt, getEmbeddingVector } from '../pipelines.effect';
import { EPrompts, defaultLabels, type ParsedMessage } from '../types';
import { analyzeEmailIntent, generateAutomaticDraft } from './index';
import { buildLabelRequest, pickLabels } from '../lib/clef-labels';
import { messageToXML, threadToXML } from './workflow-utils';
import type { WorkflowContext } from './workflow-engine';
import { mailProvider } from '../lib/mail-providers';
import { aiModels, aiText, countModelCall, gatewayFor } from '../lib/ai-models';
import type { AiScope } from '../lib/ai/scope';
import { ownMetadata, vectorId } from '../lib/ai/vectors';
import { meaningConfig, meaningIndex, type MeaningItem } from '../lib/memory/meaning';
import { getZeroAgent } from '../lib/server-utils';
import { getPrompt } from '../lib/prompt-store';
import { logError } from '../lib/log-error';
import { env } from '../env';

export type WorkflowFunction = (context: WorkflowContext) => Promise<unknown>;

const SYSTEM_LABEL = /^(INBOX|UNREAD|IMPORTANT|STARRED|SENT|DRAFT|SPAM|TRASH|CHAT)$|^CATEGORY_/;

type WorkflowResults = {
  'analyze-email-intent': ReturnType<typeof analyzeEmailIntent>;
  'generate-draft-content': { draftContent: string };
  'find-messages-to-vectorize': { messagesToVectorize: ParsedMessage[] };
  'vectorize-messages': { items: MeaningItem[] };
  'check-existing-summary': { existingSummary: { summary: string; lastMsg: string } | null };
  'generate-thread-summary': { summary: string | null };
  'generate-labels': { labels: string[]; userLabelsUsed?: { name: string; usecase: string }[] };
  'get-user-labels': { userAccountLabels: { name: string; id: string }[] };
};

const getWorkflowResult = <K extends keyof WorkflowResults>(context: WorkflowContext, key: K) =>
  context.results?.get(key) as WorkflowResults[K] | undefined;

export const workflowFunctions: Record<string, WorkflowFunction> = {
  analyzeEmailIntent: async (context) => {
    if (!context.thread.messages || context.thread.messages.length === 0) {
      throw new Error('Cannot analyze email intent: No messages in thread');
    }
    const latestMessage = context.thread.messages[context.thread.messages.length - 1];
    const emailIntent = analyzeEmailIntent(latestMessage);

    console.log('[WORKFLOW_FUNCTIONS] Analyzed email intent:', {
      threadId: context.threadId,
      isQuestion: emailIntent.isQuestion,
      isRequest: emailIntent.isRequest,
      isMeeting: emailIntent.isMeeting,
      isUrgent: emailIntent.isUrgent,
    });

    return emailIntent;
  },

  validateResponseNeeded: async (context) => {
    const intentResult = getWorkflowResult(context, 'analyze-email-intent');
    if (!intentResult) {
      console.log('[WORKFLOW_FUNCTIONS] Email intent analysis not available');
      throw new Error('Email intent analysis not available');
    }

    const requiresResponse =
      intentResult.isQuestion ||
      intentResult.isRequest ||
      intentResult.isMeeting ||
      intentResult.isUrgent;

    if (!requiresResponse) {
      console.log(
        '[WORKFLOW_FUNCTIONS] Email does not require a response, skipping draft generation',
      );
      return { requiresResponse: false };
    }

    console.log('[WORKFLOW_FUNCTIONS] Email requires a response, continuing with draft generation');

    return { requiresResponse: true };
  },

  generateAutomaticDraft: async (context) => {
    console.log('[WORKFLOW_FUNCTIONS] Generating automatic draft for thread:', context.threadId);
    console.log('[WORKFLOW_FUNCTIONS] Thread has', context.thread.messages.length, 'messages');
    console.log(
      '[WORKFLOW_FUNCTIONS] Latest message from:',
      context.thread.messages[context.thread.messages.length - 1]?.sender?.email,
    );

    const draftContent = await generateAutomaticDraft(
      context.scope,
      context.thread,
      context.foundConnection,
    );

    if (!draftContent) {
      throw new Error('Failed to generate draft content');
    }

    return { draftContent };
  },

  createDraft: async (context) => {
    const draftContentResult = getWorkflowResult(context, 'generate-draft-content');
    if (!draftContentResult?.draftContent) {
      throw new Error('No draft content available');
    }

    const latestMessage = context.thread.messages[context.thread.messages.length - 1];
    const replyTo = latestMessage.sender?.email || '';
    if (!replyTo) {
      throw new Error('Cannot create draft: No sender email in latest message');
    }
    const cc =
      latestMessage.cc
        ?.map((r) => r.email)
        .filter((email) => email && email !== context.foundConnection.email) || [];

    const originalSubject = latestMessage.subject || '';
    const replySubject = originalSubject.startsWith('Re: ')
      ? originalSubject
      : `Re: ${originalSubject}`;

    const draftData = {
      to: replyTo,
      cc: cc.join(', '),
      bcc: '',
      subject: replySubject,
      message: draftContentResult.draftContent,
      attachments: [],
      id: null,
      threadId: context.threadId,
      fromEmail: context.foundConnection.email,
      // Make it a real reply so the app can resume it when the user hits Reply.
      inReplyTo: latestMessage.messageId || undefined,
      references:
        [...(latestMessage.references?.split(/\s+/) ?? []), latestMessage.messageId]
          .filter(Boolean)
          .join(' ') || undefined,
      replyToMessageId: latestMessage.id,
      isZeroSuggestion: true,
    };

    const agent = await getZeroAgent(context.connectionId);
    const createdDraft = await agent.createDraft(draftData);
    console.log('[WORKFLOW_FUNCTIONS] Created automatic draft:', {
      threadId: context.threadId,
      draftId: createdDraft?.id,
    });

    return { draftId: createdDraft?.id || null };
  },

  findMessagesToVectorize: async (context) => {
    const { messages } = context.thread;
    // A failed read fails the step, so the run retries; ids are fixed, so re-writing is harmless.
    const missing = new Set(await meaningIndex(context.scope).missing(messages.map((m) => m.id)));
    console.log('[WORKFLOW_FUNCTIONS] Messages to vectorize:', missing.size);
    return { messagesToVectorize: messages.filter((m) => missing.has(m.id)) };
  },

  vectorizeMessages: async (context) => {
    const messages =
      getWorkflowResult(context, 'find-messages-to-vectorize')?.messagesToVectorize ?? [];
    const items = await Promise.all(
      messages.map(async (message) => ({
        messageId: message.id,
        threadId: context.threadId,
        text: (await messageToXML(message))?.slice(0, meaningConfig.maxChars) ?? '',
      })),
    );
    return { items: items.filter((item) => item.text) };
  },

  upsertEmbeddings: async (context) => {
    const items = getWorkflowResult(context, 'vectorize-messages')?.items ?? [];
    const { failed } = await meaningIndex(context.scope).upsert(items);
    // Fail after saving the rest, so the run retries only the messages that failed.
    if (failed) throw new Error(`${failed} message(s) could not be vectorized`);
    return { upserted: items.length - failed };
  },

  checkExistingSummary: async (context) => {
    console.log('[WORKFLOW_FUNCTIONS] Getting existing thread summary for:', context.threadId);
    const [vector] = await env.VECTORIZE.getByIds([
      await vectorId(context.connectionId, context.threadId),
    ]);
    const metadata = ownMetadata(vector, context.connectionId);
    if (!metadata) {
      console.log('[WORKFLOW_FUNCTIONS] No existing thread summary found');
      return { existingSummary: null };
    }

    const { summary, lastMsg } = metadata;
    if (typeof summary !== 'string' || typeof lastMsg !== 'string') {
      console.warn(
        '[WORKFLOW_FUNCTIONS] Metadata missing required string properties (summary, lastMsg), returning null',
      );
      return { existingSummary: null };
    }

    return { existingSummary: { summary, lastMsg } };
  },

  generateThreadSummary: async (context) => {
    const summaryResult = getWorkflowResult(context, 'check-existing-summary');
    const existingSummary = summaryResult?.existingSummary;

    const newestMessage = context.thread.messages[context.thread.messages.length - 1];
    if (existingSummary && existingSummary.lastMsg === newestMessage?.id) {
      console.log(
        '[WORKFLOW_FUNCTIONS] No new messages since last processing, skipping AI processing',
      );
      return { summary: existingSummary.summary };
    }

    console.log('[WORKFLOW_FUNCTIONS] Generating final thread summary');
    if (existingSummary) {
      console.log('[WORKFLOW_FUNCTIONS] Using existing summary as context');
      const summary = await summarizeThread(
        context.scope,
        context.thread.messages,
        existingSummary.summary,
      );
      return { summary };
    } else {
      console.log('[WORKFLOW_FUNCTIONS] Generating new summary without context');
      const summary = await summarizeThread(context.scope, context.thread.messages, undefined);
      return { summary };
    }
  },

  upsertThreadSummary: async (context) => {
    const summaryResult = getWorkflowResult(context, 'generate-thread-summary');
    if (!summaryResult?.summary) {
      console.log('[WORKFLOW_FUNCTIONS] No summary generated for thread');
      return { upserted: false };
    }

    const embeddingVector = await getEmbeddingVector(summaryResult.summary, context.scope);
    if (!embeddingVector) {
      console.log('[WORKFLOW_FUNCTIONS] Thread Embedding vector is null, skipping vector upsert');
      return { upserted: false };
    }

    console.log('[WORKFLOW_FUNCTIONS] Upserting thread vector');
    const newestMessage = context.thread.messages[context.thread.messages.length - 1];
    await env.VECTORIZE.upsert([
      {
        id: await vectorId(context.connectionId, context.threadId),
        metadata: {
          connection: context.connectionId,
          thread: context.threadId,
          summary: summaryResult.summary,
          lastMsg: newestMessage?.id,
        },
        values: embeddingVector,
      },
    ]);
    console.log('[WORKFLOW_FUNCTIONS] Successfully upserted thread vector');

    return { upserted: true };
  },

  getUserLabels: async (context) => {
    const agent = await getZeroAgent(context.connectionId);
    return { userAccountLabels: await agent.getUserLabels() };
  },

  generateLabels: async (context) => {
    const summaryResult = getWorkflowResult(context, 'generate-thread-summary');
    console.log(summaryResult, context.results);
    if (!summaryResult?.summary) {
      console.log('[WORKFLOW_FUNCTIONS] No summary available for label generation');
      return { labels: [] };
    }

    const userLabels = await labelCandidates(context);

    console.log('[WORKFLOW_FUNCTIONS] Generating labels for thread:', {
      userLabels,
      threadId: context.threadId,
      threadLabels: context.thread.labels,
    });

    const request = buildLabelRequest(
      aiModels.labels.model,
      summaryResult.summary,
      userLabels,
      (context.thread.labels ?? [])
        .map((label: { name: string }) => label.name)
        .filter((name: string) => name && !SYSTEM_LABEL.test(name)),
    );
    if (!request) {
      console.log('[WORKFLOW_FUNCTIONS] No label candidates for thread');
      return { labels: [], userLabelsUsed: userLabels };
    }

    await countModelCall(aiModels.labels.model, context.scope);
    const labelsResponse = await env.AI.run(aiModels.labels.model, request, {
      gateway: gatewayFor(context.scope, 'labels'),
    });

    const labels = pickLabels(userLabels, labelsResponse);
    console.log('[WORKFLOW_FUNCTIONS] Labels generated:', labels);
    return { labels, userLabelsUsed: userLabels };
  },

  applyLabels: async (context) => {
    const labelsResult = getWorkflowResult(context, 'generate-labels');
    const userLabelsResult = getWorkflowResult(context, 'get-user-labels');

    if (!labelsResult?.labels || labelsResult.labels.length === 0) {
      console.log('[WORKFLOW_FUNCTIONS] No labels to apply');
      return { applied: false };
    }

    if (!userLabelsResult?.userAccountLabels) {
      console.log('[WORKFLOW_FUNCTIONS] No user account labels available');
      return { applied: false };
    }

    let userAccountLabels: { name: string; id: string }[] = userLabelsResult.userAccountLabels;
    const generatedLabels = labelsResult.labels;

    console.log('[WORKFLOW_FUNCTIONS] Modifying thread labels:', generatedLabels);

    const agent = await getZeroAgent(context.connectionId);

    // Custom label lists are not created up front (inferred topics are, by
    // getUserTopics), so create any chosen label the account doesn't have yet.
    const missing = generatedLabels.filter(
      (name: string) =>
        !userAccountLabels.some((label) => label.name.toLowerCase() === name.toLowerCase()),
    );
    if (missing.length > 0 && context.aiLabels?.length) {
      for (const name of missing) {
        try {
          await agent.createLabel({ name }, { kind: 'tag' });
        } catch (error) {
          console.warn('[WORKFLOW_FUNCTIONS] Failed to create label', { name, error });
        }
      }
      userAccountLabels = await agent.getUserLabels();
    }

    const validLabelIds = generatedLabels
      .map((name: string) => {
        const foundLabel = userAccountLabels.find(
          (label: { name: string; id: string }) => label.name.toLowerCase() === name.toLowerCase(),
        );
        return foundLabel?.id;
      })
      .filter((id: string | undefined): id is string => id !== undefined && id !== '');

    if (validLabelIds.length > 0) {
      const currentLabelIds = context.thread.labels?.map((l: { id: string }) => l.id) || [];
      const labelsToAdd = validLabelIds.filter((id: string) => !currentLabelIds.includes(id));

      const aiManagedLabelNames = new Set(
        (labelsResult.userLabelsUsed || []).map((topic: { name: string }) =>
          topic.name.toLowerCase(),
        ),
      );

      const aiManagedLabelIds = new Set(
        userAccountLabels
          .filter((label: { name: string }) => aiManagedLabelNames.has(label.name.toLowerCase()))
          .map((label: { id: string }) => label.id),
      );

      const labelsToRemove = currentLabelIds.filter(
        (id: string) => aiManagedLabelIds.has(id) && !validLabelIds.includes(id),
      );

      if (labelsToAdd.length > 0 || labelsToRemove.length > 0) {
        console.log('[WORKFLOW_FUNCTIONS] Applying label changes:', {
          add: labelsToAdd,
          remove: labelsToRemove,
        });
        // Persisted per provider (Gmail labels, IMAP keywords, else app-kept), so the
        // labels survive re-imports and later changes to the thread.
        await agent.applyAiLabels(context.threadId, labelsToAdd, labelsToRemove);
        console.log('[WORKFLOW_FUNCTIONS] Successfully modified thread labels');
        return { applied: true, added: labelsToAdd.length, removed: labelsToRemove.length };
      } else {
        console.log('[WORKFLOW_FUNCTIONS] No label changes needed - labels already match');
        return { applied: false };
      }
    }

    console.log('[WORKFLOW_FUNCTIONS] No valid labels found in user account');
    return { applied: false };
  },

  /**
   * Providers without native inbox categories get one from headers at sync. With a thread
   * summary available, ask the model for the Personal / Promotions / Updates category and
   * store it as the thread's override (never over a category the user chose).
   */
  classifyCategory: async (context) => {
    if (mailProvider(context.foundConnection.providerId).capabilities.categories !== 'assigned')
      return { skipped: 'provider' };
    const summary = getWorkflowResult(context, 'generate-thread-summary')?.summary;
    if (!summary) return { skipped: 'no_summary' };
    const latest = context.thread.messages[context.thread.messages.length - 1];
    const answer = (
      (await aiText('category', context.scope, [
        {
          role: 'system',
          content: CATEGORY_CLASSIFIER_PROMPT,
        },
        {
          role: 'user',
          content: `From: ${latest?.sender?.name ?? ''} <${latest?.sender?.email ?? ''}>\nSubject: ${latest?.subject ?? ''}\nSummary: ${summary}`,
        },
      ])) ?? ''
    )
      .trim()
      .toLowerCase();
    const category = (['personal', 'promotions', 'updates'] as const).find((value) =>
      answer.startsWith(value),
    );
    if (!category) return { skipped: 'unparsed', answer };
    const agent = await getZeroAgent(context.connectionId);
    await agent.setThreadCategory(context.threadId, category, 'ai');
    return { category };
  },
};

const CATEGORY_CLASSIFIER_PROMPT = `You sort emails into exactly one inbox tab.
- personal: written by a person to the user (conversations, replies, direct requests), including work mail from colleagues or clients.
- promotions: marketing, newsletters, offers, deals, product announcements, event invitations sent in bulk.
- updates: automated notifications, receipts, orders, shipping, bills, statements, account and security alerts, reminders, mailing-list and forum digests.
Answer with one word: personal, promotions or updates.`;

/** The user's custom label list, else topics learned from the inbox, else defaults. */
const labelCandidates = async (
  context: WorkflowContext,
): Promise<{ name: string; usecase: string }[]> => {
  if (context.aiLabels?.length) return context.aiLabels;
  try {
    const agent = await getZeroAgent(context.connectionId);
    const userTopics = await agent.getUserTopics();
    if (userTopics.length > 0)
      return userTopics.map((topic) => ({ name: topic.topic, usecase: topic.usecase }));
    console.log('[WORKFLOW_FUNCTIONS] No user topics found, using defaults');
  } catch (error) {
    logError('get user topics, using default labels', error, undefined, {
      id: context.connectionId,
      org: context.scope.orgId,
    });
  }
  return defaultLabels;
};

// Helper function for thread summarization
const summarizeThread = async (
  scope: AiScope,
  messages: ParsedMessage[],
  existingSummary?: string,
): Promise<string | null> => {
  try {
    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      console.log('[SUMMARIZE_THREAD] No messages provided for summarization');
      return null;
    }

    const prompt = await threadToXML(messages, existingSummary);
    if (!prompt) {
      console.log('[SUMMARIZE_THREAD] Failed to generate thread XML');
      return null;
    }

    const system = appendSecurePrompt(
      await getPrompt(
        scope.connectionId,
        existingSummary ? EPrompts.ReSummarizeThread : EPrompts.SummarizeThread,
      ),
    );
    return await aiText('threadSummary', scope, [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ]);
  } catch (error) {
    logError(existingSummary ? 're-summarize thread' : 'summarize thread', error, undefined, {
      id: scope.connectionId,
      org: scope.orgId,
    });
    return null;
  }
};
