import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import { createWorktree, removeWorktree } from './worktree.ts';

const execFile = promisify(execFileCallback);

async function initTempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'demo-factory-git-'));
  await execFile('git', ['init', '-b', 'main'], { cwd: dir });
  await execFile('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  await execFile('git', ['config', 'user.name', 'Test User'], { cwd: dir });
  await writeFile(join(dir, 'README.md'), '# Repo\n');
  await execFile('git', ['add', 'README.md'], { cwd: dir });
  await execFile('git', ['commit', '-m', 'chore: initial'], { cwd: dir });
  return dir;
}

describe('git worktree manager', () => {
  it('creates an isolated worktree on a dedicated branch and cleans it up', async () => {
    const repoRoot = await initTempRepo();
    const workspacesDir = await mkdtemp(join(tmpdir(), 'demo-factory-workspaces-'));

    try {
      const worktree = await createWorktree({ repoRoot, taskId: 'issue-42', workspacesDir });

      assert.equal(worktree.id, 'issue-42');
      assert.equal(worktree.branch, 'feat/issue-42');
      assert.equal(worktree.path, join(workspacesDir, 'issue-42'));

      const { stdout: branchOut } = await execFile('git', ['branch', '--show-current'], { cwd: worktree.path });
      assert.equal(branchOut.trim(), 'feat/issue-42');

      await writeFile(join(worktree.path, 'agent-change.txt'), 'isolated change\n');
      await execFile('git', ['add', 'agent-change.txt'], { cwd: worktree.path });
      await execFile('git', ['commit', '-m', 'feat: isolated change'], { cwd: worktree.path });

      const mainReadme = await readFile(join(repoRoot, 'README.md'), 'utf8');
      assert.equal(mainReadme, '# Repo\n');
      await assert.rejects(access(join(repoRoot, 'agent-change.txt')));

      await removeWorktree(worktree, { deleteBranch: true });
      await assert.rejects(access(worktree.path));

      const { stdout: branches } = await execFile('git', ['branch', '--list', 'feat/issue-42'], { cwd: repoRoot });
      assert.equal(branches.trim(), '');
    } finally {
      await rm(repoRoot, { recursive: true, force: true });
      await rm(workspacesDir, { recursive: true, force: true });
    }
  });

  it('rejects unsafe task IDs containing path traversal or invalid characters', async () => {
    const repoRoot = await initTempRepo();
    try {
      await assert.rejects(createWorktree({ repoRoot, taskId: '../escape' }), /Invalid taskId/);
      await assert.rejects(createWorktree({ repoRoot, taskId: '' }), /Invalid taskId/);
      await assert.rejects(createWorktree({ repoRoot, taskId: 'issue 1' }), /Invalid taskId/);
    } finally {
      await rm(repoRoot, { recursive: true, force: true });
    }
  });
});
