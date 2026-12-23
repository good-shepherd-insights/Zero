import { DEFAULT_LABEL_COLOR } from '@/lib/label-colors';
import { trpcClient } from '@/providers/query-provider';
import { formatDateTime } from '@/lib/timezones';
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
const getCurrentThreadId = () => {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    return params.get('threadId');
  }
  return null;
};

const cleanNameDisplay = (name?: string) => {
  if (!name) return '';
  return name.replace(/["<>]/g, '');
};

export const toolExecutors = {
  listEmails: async (params: { folder: string; query: string; maxResults: number }) => {
    try {
      const result = await trpcClient.mail.listThreads.query({
        folder: params.folder || 'INBOX',
        q: params.query,
      });

      const threads = await Promise.all(
        result.threads
          .slice(0, params.maxResults || 10)
          .map(async ({ id }) => ({ id, detail: await trpcClient.mail.get.query({ id }) })),
      );

      return {
        success: true,
        incomplete: result.incomplete,
        threads: threads.flatMap(({ id, detail }) =>
          detail.latest
            ? [
                {
                  id,
                  subject: detail.latest.subject,
                  from: detail.latest.sender,
                  date: detail.latest.receivedOn,
                  preview: detail.latest.body.slice(0, 200),
                  hasUnread: detail.hasUnread,
                },
              ]
            : [],
        ),
      };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  getEmail: async (params: { threadId?: string; thread_id?: string; id?: string }) => {
    try {
      // Handle various ways the AI might pass the threadId
      let threadId = null;

      // Check for threadId in various formats
      if (params.threadId && typeof params.threadId === 'string' && params.threadId.trim()) {
        threadId = params.threadId.trim();
      } else if (
        params.thread_id &&
        typeof params.thread_id === 'string' &&
        params.thread_id.trim()
      ) {
        threadId = params.thread_id.trim();
      } else if (params.id && typeof params.id === 'string' && params.id.trim()) {
        threadId = params.id.trim();
      } else {
        // Fall back to current thread from URL
        threadId = getCurrentThreadId();
      }

      if (!threadId) {
        return {
          success: false,
          error: 'No email is currently open. Please open an email first or provide a thread ID.',
          hint: 'You can refer to "this email" or "the current email" when an email is open.',
        };
      }

      const result = await trpcClient.mail.get.query({ id: threadId });
      return {
        success: true,
        thread: result,
        currentThreadId: threadId,
        message: `Retrieved email with thread ID: ${threadId}`,
      };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  sendEmail: async (params: {
    to: string[];
    subject: string;
    message: string;
    threadId: string;
  }) => {
    try {
      const { held } = await trpcClient.mail.send.mutate({
        to: params.to.map((email: string) => ({ email })),
        subject: params.subject,
        message: params.message,
        threadId: params.threadId,
        serverSigns: true,
      });
      return {
        success: true,
        message: held?.waiting
          ? `Not sent yet, at least not to everyone: its sending hours or limits hold it until ${held.dueAt}. Say it is waiting until then, never that it was sent, and do not send it again.`
          : 'Email sent successfully',
      };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  markAsRead: async (params: { threadIds: string[] }) => {
    try {
      await trpcClient.mail.markAsRead.mutate({ ids: params.threadIds });
      return { success: true, message: 'Emails marked as read' };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  markAsUnread: async (params: { threadIds: string[] }) => {
    try {
      await trpcClient.mail.markAsUnread.mutate({ ids: params.threadIds });
      return { success: true, message: 'Emails marked as unread' };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  archiveEmails: async (params: { threadIds: string[] }) => {
    try {
      await trpcClient.mail.bulkArchive.mutate({ ids: params.threadIds });
      return { success: true, message: 'Emails archived' };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  deleteEmails: async (params: { threadIds: string[] }) => {
    try {
      await trpcClient.mail.bulkDelete.mutate({ ids: params.threadIds });
      return { success: true, message: 'Emails moved to trash' };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  deleteEmail: async () => {
    const threadId = getCurrentThreadId();
    if (!threadId) {
      return {
        success: false,
        error: 'No email is currently open. Please open an email first.',
        hint: 'When an email is open, you can ask me to "delete this email" without specifying an ID.',
      };
    }
    try {
      await trpcClient.mail.bulkDelete.mutate({ ids: [threadId] });
      return { success: true, message: 'Email deleted' };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  createLabel: async (params: { name: string; backgroundColor: string; textColor: string }) => {
    console.log('params:', params);

    try {
      await trpcClient.labels.create.mutate({
        name: params.name,
        color: {
          backgroundColor: params.backgroundColor || DEFAULT_LABEL_COLOR.backgroundColor,
          textColor: params.textColor || DEFAULT_LABEL_COLOR.textColor,
        },
      });

      return { success: true, message: 'Label created' };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  applyLabel: async (params: { threadIds: string[]; label: string }) => {
    try {
      const labels = await trpcClient.labels.list.query();
      const label = labels.find((label) => label.name === params.label);
      if (!label) {
        return { success: false, error: 'Label not found' };
      }

      await trpcClient.mail.modifyLabels.mutate({
        threadId: params.threadIds,
        addLabels: [label.id],
        removeLabels: [],
      });
      return { success: true, message: 'Label applied' };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  removeLabel: async (params: { threadIds: string[]; label: string }) => {
    try {
      const threadId = getCurrentThreadId();
      if (!threadId) {
        return {
          success: false,
          error: 'No email is currently open. Please open an email first.',
          hint: 'When an email is open, you can ask me to "apply a label" without specifying an ID.',
        };
      }

      const thread = await trpcClient.mail.get.query({ id: threadId });
      const labels = thread.labels;
      const label = labels.find((label) => label.name === params.label);
      if (!label) {
        return { success: false, error: 'Label not found' };
      }

      await trpcClient.mail.modifyLabels.mutate({
        threadId: params.threadIds,
        addLabels: [],
        removeLabels: [label.id],
      });
      return { success: true, message: 'Label removed' };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  searchEmails: async (params: { question: string; maxResults?: number }) => {
    try {
      // just a simple search for now
      const result = await trpcClient.mail.listThreads.query({
        q: params.question,
        folder: 'INBOX',
      });

      const threads = await Promise.all(
        result.threads
          .slice(0, params.maxResults || 5)
          .map(async ({ id }) => ({ id, detail: await trpcClient.mail.get.query({ id }) })),
      );

      return {
        success: true,
        incomplete: result.incomplete,
        results: threads.flatMap(({ id, detail }) =>
          detail.latest
            ? [
                {
                  id,
                  subject: detail.latest.subject,
                  from: detail.latest.sender,
                  date: detail.latest.receivedOn,
                  preview: detail.latest.body.slice(0, 200),
                },
              ]
            : [],
        ),
      };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  webSearch: async (params: { query: string }) => {
    console.log(params);
    const threadId = getCurrentThreadId();
    if (!threadId) {
      return {
        success: false,
        error: 'No email is currently open. Please open an email first.',
        hint: 'When an email is open, you can ask me to "summarize this email" without specifying an ID.',
      };
    }
    try {
      const thread = await trpcClient.mail.get.query({ id: threadId });

      const emailContent = thread.messages?.map((m) => m.body).join('\n\n') || '';
      const subject = thread.latest?.subject || 'No subject';
      const from = thread.latest?.sender?.email || 'Unknown sender';
      const senderName = cleanNameDisplay(thread.latest?.sender?.name);
      const receivedDate = thread.latest?.receivedOn
        ? formatDateTime(thread.latest.receivedOn, { dateStyle: 'medium', timeStyle: 'short' })
        : 'Unknown date';
      const messageCount = thread.messages?.length || 0;

      const emailContextPrompt = `You are analyzing an email thread to answer a specific question.

      EMAIL THREAD CONTEXT:
      - Subject: ${subject}
      - From: ${senderName} (${from})
      - Date: ${receivedDate}
      - Number of messages: ${messageCount}
      - Has unread messages: ${thread.hasUnread ? 'Yes' : 'No'}

      EMAIL CONTENT:
      ${emailContent}

      USER'S QUESTION:
      ${params.query}

      Please provide a focused answer to the user's question based on the email content above. If the question asks for a summary, provide a concise summary. If it asks for specific information, extract and provide just that information. Always base your response on the actual email content provided you can also do web search if needed.`;

      const { text } = await trpcClient.ai.webSearch.mutate({
        query: emailContextPrompt,
      });

      return {
        success: true,
        result: text,
      };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
  summarizeEmail: async () => {
    try {
      const threadId = getCurrentThreadId();

      if (!threadId) {
        return {
          success: false,
          error: 'No email is currently open. Please open an email first.',
          hint: 'When an email is open, you can ask me to "summarize this email" without specifying an ID.',
        };
      }

      try {
        const thread = await trpcClient.mail.get.query({ id: threadId });

        const emailContent = thread.messages?.map((m) => m.body).join('\n\n') || '';
        const subject = thread.latest?.subject || 'No subject';
        const from = thread.latest?.sender?.email || 'Unknown sender';
        const senderName = cleanNameDisplay(thread.latest?.sender?.name);
        const receivedDate = thread.latest?.receivedOn
          ? formatDateTime(thread.latest.receivedOn, { dateStyle: 'medium', timeStyle: 'short' })
          : 'Unknown date';
        const messageCount = thread.messages?.length || 0;

        const emailSummaryPrompt = `Please provide a concise summary of the following email thread:

        THREAD INFORMATION:
        - Subject: ${subject}
        - From: ${senderName} (${from})
        - Date: ${receivedDate}
        - Number of messages: ${messageCount}
        - Has unread messages: ${thread.hasUnread ? 'Yes' : 'No'}

        EMAIL CONTENT:
        ${emailContent}

        Please provide a brief 2-3 sentence summary covering:
        1. The main topic and purpose
        2. Any key action items or decisions needed
        3. The urgency level`;

        const { text } = await trpcClient.ai.webSearch.mutate({
          query: emailSummaryPrompt,
        });

        return {
          success: true,
          result: {
            threadId: threadId,
            subject: subject,
            from: from,
            senderName: senderName,
            messageCount: messageCount,
            hasUnread: thread.hasUnread,
            summary: text,
            message: `Successfully summarized email thread: ${threadId}`,
          },
        };
      } catch (error) {
        console.error(error);
        return {
          success: false,
          error: 'Failed to fetch email for summarization',
        };
      }
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  },
};
