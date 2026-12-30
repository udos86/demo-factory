import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DockerContainerRunner, type DockerClientLike, type DockerContainerLike } from './docker-runner.ts';
import type { ContainerRunRequest } from './interface.ts';

function encodeDockerStreamFrame(streamType: 1 | 2, payload: string): Buffer {
  const body = Buffer.from(payload, 'utf8');
  const header = Buffer.alloc(8);
  header.writeUInt8(streamType, 0);
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

function makeRequest(overrides: Partial<ContainerRunRequest> = {}): ContainerRunRequest {
  return {
    name: 'agent-implement-issue-42',
    image: 'demo-factory-agent:latest',
    command: ['codex', 'exec', 'hello'],
    env: { OPENAI_API_KEY: 'sk-test' },
    workingDir: '/workspace',
    mounts: [{ hostPath: '/tmp/worktrees/issue-42', containerPath: '/workspace' }, { hostPath: '/tmp/plan.md', containerPath: '/run/plan.md', readOnly: true }],
    timeoutSeconds: 60,
    ...overrides,
  };
}

describe('DockerContainerRunner', () => {
  it('runs a container with mounts and env, captures stdout/stderr, and removes the container', async () => {
    const calls: string[] = [];
    let capturedCreateOpts: Record<string, unknown> | undefined;

    const fakeContainer: DockerContainerLike = {
      start: async () => {
        calls.push('start');
      },
      wait: async () => {
        calls.push('wait');
        return { StatusCode: 0 };
      },
      logs: async () => {
        calls.push('logs');
        return Buffer.concat([encodeDockerStreamFrame(1, 'hello stdout\n'), encodeDockerStreamFrame(2, 'warn stderr\n')]);
      },
      kill: async () => {
        calls.push('kill');
      },
      remove: async (opts) => {
        calls.push(`remove:${Boolean(opts?.force)}`);
      },
    };

    const fakeDocker: DockerClientLike = {
      createContainer: async (opts) => {
        capturedCreateOpts = opts as unknown as Record<string, unknown>;
        calls.push('create');
        return fakeContainer;
      },
    };

    const runner = new DockerContainerRunner(fakeDocker);
    const result = await runner.run(makeRequest());

    assert.equal(result.exitCode, 0);
    assert.equal(result.timedOut, false);
    assert.equal(result.stdout, 'hello stdout\n');
    assert.equal(result.stderr, 'warn stderr\n');
    assert.ok(result.durationMs >= 0);
    assert.deepEqual(calls, ['create', 'start', 'wait', 'logs', 'remove:true']);
    assert.deepEqual(capturedCreateOpts?.['Env'], ['OPENAI_API_KEY=sk-test']);
    assert.deepEqual((capturedCreateOpts?.['HostConfig'] as Record<string, unknown>)['Binds'], ['/tmp/worktrees/issue-42:/workspace', '/tmp/plan.md:/run/plan.md:ro']);
  });

  it('kills and removes the container when timeoutSeconds is exceeded', async () => {
    const calls: string[] = [];

    const fakeContainer: DockerContainerLike = {
      start: async () => {
        calls.push('start');
      },
      wait: async () => new Promise(() => {
        // Never resolves to simulate a hung container.
      }),
      logs: async () => {
        calls.push('logs');
        return encodeDockerStreamFrame(1, 'partial output');
      },
      kill: async () => {
        calls.push('kill');
      },
      remove: async () => {
        calls.push('remove');
      },
    };

    const fakeDocker: DockerClientLike = {
      createContainer: async () => fakeContainer,
    };

    const runner = new DockerContainerRunner(fakeDocker);
    const result = await runner.run(makeRequest({ timeoutSeconds: 0.05 }));

    assert.equal(result.timedOut, true);
    assert.equal(result.exitCode, 124);
    assert.equal(result.stdout, 'partial output');
    assert.ok(calls.includes('kill'));
    assert.ok(calls.includes('remove'));
  });

  it('still removes the container if start throws', async () => {
    let removed = false;

    const fakeContainer: DockerContainerLike = {
      start: async () => {
        throw new Error('docker start failed');
      },
      wait: async () => ({ StatusCode: 0 }),
      logs: async () => Buffer.alloc(0),
      kill: async () => {},
      remove: async () => {
        removed = true;
      },
    };

    const runner = new DockerContainerRunner({ createContainer: async () => fakeContainer });

    await assert.rejects(runner.run(makeRequest()), /docker start failed/);
    assert.equal(removed, true);
  });
});
