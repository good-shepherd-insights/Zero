/*
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import {
  createDefaultWorkflows,
  type WorkflowContext,
} from './thread-workflow-utils/workflow-engine';
import { AI_WORKFLOWS, isAiEnabled, planLiveRun, summariesEnabled } from './lib/ai-settings';
import { RunCoalescer, liveRunStatus, type LiveRunResult } from './lib/thread-ai-dispatch';
import { aiWorkflowsAllowed, getMailboxAi, limitAi, recordAiRun } from './lib/ai-access';
import { isConnectionActive } from './lib/connection-status';
import { findMailProvider } from './lib/mail-providers';
import { DurableObject } from 'cloudflare:workers';
import { getZeroAgent } from './lib/server-utils';
import type { AiSettings } from './lib/schemas';
import type { AiScope } from './lib/ai/scope';
import { logError } from './lib/log-error';
import { connection } from './db/schema';
import type { ZeroEnv } from './env';
import { eq } from 'drizzle-orm';
import { createDb } from './db';

export type ThreadWorkflowParams = {
  connectionId: string;
  threadId: string;
  providerId: string;
};

type SummaryStep = { summary?: string | null } | undefined;

/**
 * Runs the AI thread workflows (auto-draft, message vectors, thread summary, labels).
 * Addressed per `${connectionId}:${threadId}`, so one instance owns one thread and
 * the coalescer keeps runs for that thread from overlapping.
 */
export class WorkflowRunner extends DurableObject<ZeroEnv> {
  private runs = new RunCoalescer();

  /**
   * Entry point for live mail from mailbox sync. Runs only where the holder's plan has
   * aiWorkflows, within its aiPerMinute (limitAi), and each run is recorded as usage.
   * `skipDraft` is set on retries so a reply draft is never created twice.
   */
  public runLiveThreadWorkflow(
    params: ThreadWorkflowParams,
    runKey: string,
    options: { skipDraft?: boolean } = {},
  ): Promise<LiveRunResult> {
    const skipDraft = Boolean(options.skipDraft);
    return this.runs.run(`live:${skipDraft}`, async () => {
      if (this.workflowsDisabled())
        return { status: 'skipped', draftAttempted: false, reason: 'workflows_disabled' };
      const user = await this.loadUser(params.connectionId);
      if (!user) return { status: 'skipped', draftAttempted: false, reason: 'no_connection' };
      // Always mode: new mail is queued for facts; the mailbox draws them under its own rules.
      if (isAiEnabled(user.settings) && user.settings.memoryFacts === 'proactive')
        await (await getZeroAgent(params.connectionId))
          .queueFacts(params.threadId)
          .catch((error: unknown) =>
            logError('memory facts queue', error, undefined, { id: params.connectionId }),
          );
      const plan = planLiveRun(user.settings, { skipDraft });
      if (!plan) return { status: 'skipped', draftAttempted: false, reason: 'features_off' };
      if (!(await aiWorkflowsAllowed(user.work.scope)))
        return { status: 'skipped', draftAttempted: false, reason: 'not_entitled' };
      // Past the plan's AI limit the run waits for failAiRun's backoff, like a failed step.
      if (
        await limitAi(user.work).then(
          () => false,
          () => true,
        )
      )
        return { status: 'retry', draftAttempted: false, reason: 'rate_limited' };

      const outcome = await this.execute(params, plan.workflows, {
        ...user.work,
        settings: user.settings,
      });
      if (!outcome) return { status: 'skipped', draftAttempted: false, reason: 'no_messages' };

      await recordAiRun(user.work.scope, runKey);
      const summary = outcome.results.get('generate-thread-summary') as SummaryStep;
      const status = liveRunStatus(outcome.errors.size, plan.summary, summary?.summary);
      return {
        status,
        draftAttempted: plan.draft,
        reason: status === 'retry' ? 'step_failed' : undefined,
      };
    });
  }

  /**
   * Summarizes a thread on demand (opened thread with no stored summary). Runs only
   * the summary workflow, never drafts or labels. Returns the long summary so the
   * caller doesn't depend on the Vectorize write being readable yet.
   */
  public generateThreadSummary(params: ThreadWorkflowParams): Promise<string | null> {
    return this.runs.run('summary', async () => {
      if (this.workflowsDisabled()) return null;
      const user = await this.loadUser(params.connectionId);
      if (!user || !summariesEnabled(user.settings)) return null;
      if (!(await aiWorkflowsAllowed(user.work.scope))) return null;
      if (
        await limitAi(user.work).then(
          () => false,
          () => true,
        )
      )
        return null;
      const outcome = await this.execute(params, [AI_WORKFLOWS.summary], {
        ...user.work,
        settings: user.settings,
      });
      const summary = (outcome?.results.get('generate-thread-summary') as SummaryStep)?.summary;
      if (!outcome || !summary) return null;
      const lastMsg = outcome.lastMessageId ?? 'none';
      await recordAiRun(
        user.work.scope,
        `summary:${params.connectionId}:${params.threadId}:${lastMsg}`,
      );
      return summary;
    });
  }

  /** `DISABLE_WORKFLOWS=true` is the kill switch for every AI thread workflow. */
  private workflowsDisabled() {
    return this.env.DISABLE_WORKFLOWS === 'true';
  }

  /** The mailbox's AI work and its holder's AI settings, resolved once per run. */
  private loadUser(connectionId: string) {
    return getMailboxAi(connectionId);
  }

  /** Loads the thread and runs the named workflows as one chain (shared results). */
  private async execute(
    params: ThreadWorkflowParams,
    workflowNames: string[],
    { scope, settings }: { scope: AiScope; settings: AiSettings },
  ) {
    // Every provider is read through its mailbox DO (agent.getThread, createDraft, labels),
    // so the workflows themselves are provider-agnostic.
    if (!findMailProvider(params.providerId))
      throw new Error(`Unsupported provider ${params.providerId}`);

    const { db, conn } = createDb(this.env.HYPERDRIVE.connectionString);
    let foundConnection: typeof connection.$inferSelect | undefined;
    try {
      [foundConnection] = await db
        .select()
        .from(connection)
        .where(eq(connection.id, params.connectionId));
    } finally {
      await conn.end().catch(() => {});
    }
    if (!foundConnection) throw new Error(`Connection not found ${params.connectionId}`);
    if (!isConnectionActive(foundConnection))
      throw new Error(`Connection is not authorized ${params.connectionId}`);

    const agent = await getZeroAgent(foundConnection.id);
    const thread = await agent.getThread(params.threadId);
    if (!thread.messages?.length) return null;

    const engine = createDefaultWorkflows();
    const context: WorkflowContext = {
      connectionId: params.connectionId,
      scope,
      threadId: params.threadId,
      thread,
      foundConnection,
      results: new Map<string, unknown>(),
      aiLabels: settings.labels,
    };
    // A chain, not separate executeWorkflow calls: label generation reads the
    // summary step's result, which only a shared result map carries over.
    const { results, errors } = await engine.executeWorkflowChain(workflowNames, context);
    engine.clearContext(context);
    errors.forEach((error, step) =>
      logError(`thread workflow step ${step}`, error, undefined, {
        id: params.connectionId,
        org: scope.orgId,
      }),
    );
    return { results, errors, lastMessageId: thread.messages.at(-1)?.id };
  }
}
