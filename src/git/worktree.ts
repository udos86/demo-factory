/**
 * Manages isolated per-task Git worktrees so agents never modify `main` directly.
 */
import { execFile as execFileCallback } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

const VALID_TASK_ID = /^[a-zA-Z0-9._-]+$/;

export interface CreateWorktreeOptions {
  repoRoot: string;
  taskId: string;
  workspacesDir?: string;
  baseRef?: string;
  branchPrefix?: string;
}

export interface WorktreeHandle {
  id: string;
  branch: string;
  path: string;
  repoRoot: string;
}

export interface RemoveWorktreeOptions {
  deleteBranch?: boolean;
}

/** Rejects task IDs with path traversal or characters outside `[a-zA-Z0-9._-]`. */
function validateTaskId(taskId: string): void {
  if (!VALID_TASK_ID.test(taskId) || taskId === '.' || taskId === '..' || taskId.includes('..')) {
    throw new Error(`Invalid taskId "${taskId}": must match ${VALID_TASK_ID} without path traversal`);
  }
}

/** Creates a new Git worktree at `<workspacesDir>/<taskId>` on branch `<branchPrefix>/<taskId>`. Rejects unsafe/traversal task IDs. */
export async function createWorktree(options: CreateWorktreeOptions): Promise<WorktreeHandle> {
  validateTaskId(options.taskId);

  const repoRoot = resolve(options.repoRoot);
  const workspacesDir = resolve(options.workspacesDir ?? resolve(repoRoot, '../workspaces'));
  const worktreePath = join(workspacesDir, options.taskId);
  const branchPrefix = options.branchPrefix ?? 'feat';
  const branch = `${branchPrefix}/${options.taskId}`;
  const baseRef = options.baseRef ?? 'HEAD';

  await mkdir(workspacesDir, { recursive: true });
  await execFile('git', ['worktree', 'add', worktreePath, '-b', branch, baseRef], { cwd: repoRoot });

  return { id: options.taskId, branch, path: worktreePath, repoRoot };
}

/** Force-removes a worktree directory and optionally deletes its local branch. */
export async function removeWorktree(handle: WorktreeHandle, options: RemoveWorktreeOptions = {}): Promise<void> {
  await execFile('git', ['worktree', 'remove', '--force', handle.path], { cwd: handle.repoRoot });

  if (options.deleteBranch) {
    await execFile('git', ['branch', '-D', handle.branch], { cwd: handle.repoRoot });
  }
}
