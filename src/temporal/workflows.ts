/**
 * Deterministic Temporal workflow definitions. Must not perform direct I/O, filesystem, or network calls.
 */
import { proxyActivities } from '@temporalio/workflow';
import type { FactoryActivities, ImplementTaskInput, ImplementTaskResult } from './activities.ts';

const { prepareWorktree, cleanupWorktree } = proxyActivities<FactoryActivities>({ startToCloseTimeout: '1 minute' });
const { runAgentInContainer } = proxyActivities<FactoryActivities>({ startToCloseTimeout: '15 minutes', retry: { maximumAttempts: 1 } });

const DEFAULT_AGENT_NAME = 'implement';

/** Creates an isolated Git worktree, runs the target registry agent inside an ephemeral container, and optionally cleans up the worktree. */
export async function implementTaskWorkflow(input: ImplementTaskInput): Promise<ImplementTaskResult> {
  const agentName = input.agentName ?? DEFAULT_AGENT_NAME;
  const worktree = await prepareWorktree({
    taskId: input.taskId,
    ...(input.repoRoot ? { repoRoot: input.repoRoot } : {}),
    ...(input.workspacesDir ? { workspacesDir: input.workspacesDir } : {}),
  });

  try {
    const agentRun = await runAgentInContainer({ agentName, taskId: input.taskId, taskPrompt: input.taskPrompt, worktreePath: worktree.path });
    return { taskId: input.taskId, branch: worktree.branch, worktreePath: worktree.path, agentRun };
  } finally {
    if (input.cleanupWorktree) {
      await cleanupWorktree(worktree);
    }
  }
}
