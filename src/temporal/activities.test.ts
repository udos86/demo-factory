import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import { DockerContainerRunner } from '../runner/docker-runner.ts';
import { RUNNER_TYPES } from '../runner/interface.ts';
import { ENV_VARS, createContainerRunner, createFactoryActivities } from './activities.ts';

const execFile = promisify(execFileCallback);

async function initTempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'demo-factory-act-repo-'));
  await execFile('git', ['init', '-b', 'main'], { cwd: dir });
  await execFile('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  await execFile('git', ['config', 'user.name', 'Test User'], { cwd: dir });
  await writeFile(join(dir, 'README.md'), '# Target Repo\n');
  await execFile('git', ['add', 'README.md'], { cwd: dir });
  await execFile('git', ['commit', '-m', 'chore: initial'], { cwd: dir });
  return dir;
}

describe('createContainerRunner', () => {
  it('defaults to DockerContainerRunner when FACTORY_RUNNER is unset or docker', () => {
    assert.ok(createContainerRunner({}) instanceof DockerContainerRunner);
    assert.ok(createContainerRunner({ [ENV_VARS.RUNNER]: RUNNER_TYPES.DOCKER }) instanceof DockerContainerRunner);
  });

  it('rejects unsupported FACTORY_RUNNER values', () => {
    assert.throws(() => createContainerRunner({ [ENV_VARS.RUNNER]: 'podman' }), /Unsupported FACTORY_RUNNER value "podman"/);
  });
});

describe('prepareWorktree activity target repo configuration', () => {
  it('throws when neither FACTORY_TARGET_REPO nor input.repoRoot is provided', async () => {
    const { prepareWorktree } = createFactoryActivities({ env: {} });

    await assert.rejects(prepareWorktree({ taskId: 'issue-1' }), /FACTORY_TARGET_REPO/);
  });

  it('uses FACTORY_TARGET_REPO and FACTORY_WORKSPACES_DIR from env', async () => {
    const targetRepo = await initTempRepo();
    const workspacesDir = await mkdtemp(join(tmpdir(), 'demo-factory-act-ws-'));

    try {
      const { prepareWorktree, cleanupWorktree } = createFactoryActivities({
        env: { [ENV_VARS.TARGET_REPO]: targetRepo, [ENV_VARS.WORKSPACES_DIR]: workspacesDir },
      });

      const handle = await prepareWorktree({ taskId: 'issue-7' });
      assert.equal(handle.repoRoot, targetRepo);
      assert.equal(handle.path, join(workspacesDir, 'issue-7'));
      assert.equal(handle.branch, 'feat/issue-7');

      await cleanupWorktree(handle, true);
    } finally {
      await rm(targetRepo, { recursive: true, force: true });
      await rm(workspacesDir, { recursive: true, force: true });
    }
  });
});
