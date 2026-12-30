import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { V1Job } from '@kubernetes/client-node';
import type { ContainerRunRequest } from './interface.ts';
import { KubernetesContainerRunner, type K8sBatchApiLike, type K8sCoreApiLike } from './k8s-runner.ts';

function makeRequest(overrides: Partial<ContainerRunRequest> = {}): ContainerRunRequest {
  return {
    name: 'Agent_Implement_42',
    image: 'demo-factory-agent:latest',
    command: ['codex', 'exec', 'hello'],
    env: { OPENAI_API_KEY: 'sk-test' },
    workingDir: '/workspace',
    mounts: [{ hostPath: '/tmp/worktrees/issue-42', containerPath: '/workspace' }, { hostPath: '/tmp/plan.md', containerPath: '/run/plan.md', readOnly: true }],
    timeoutSeconds: 300,
    ...overrides,
  };
}

describe('KubernetesContainerRunner', () => {
  it('creates an ephemeral Job with ttlSecondsAfterFinished=0, activeDeadlineSeconds, mounts, collects logs, and deletes the Job', async () => {
    let createdJob: V1Job | undefined;
    let deletedJobName: string | undefined;
    let statusChecks = 0;

    const batchApi: K8sBatchApiLike = {
      createNamespacedJob: async ({ body }) => {
        createdJob = body;
        return body;
      },
      readNamespacedJobStatus: async () => {
        statusChecks += 1;
        return statusChecks < 2 ? { status: { active: 1 } } : { status: { succeeded: 1 } };
      },
      deleteNamespacedJob: async ({ name }) => {
        deletedJobName = name;
        return {};
      },
    };

    const coreApi: K8sCoreApiLike = {
      listNamespacedPod: async () => ({
        items: [
          {
            metadata: { name: 'agent-implement-42-pod' },
            status: {
              containerStatuses: [
                { name: 'agent', image: 'demo-factory-agent:latest', imageID: 'img-1', ready: false, restartCount: 0, state: { terminated: { exitCode: 0 } } },
              ],
            },
          },
        ],
      }),
      readNamespacedPodLog: async () => 'agent completed successfully\n',
    };

    const runner = new KubernetesContainerRunner({ batchApi, coreApi, namespace: 'demo-factory', pollIntervalMs: 5 });
    const result = await runner.run(makeRequest());

    assert.equal(result.exitCode, 0);
    assert.equal(result.timedOut, false);
    assert.equal(result.stdout, 'agent completed successfully\n');
    assert.equal(createdJob?.metadata?.name, 'agent-implement-42');
    assert.equal(createdJob?.spec?.ttlSecondsAfterFinished, 0);
    assert.equal(createdJob?.spec?.activeDeadlineSeconds, 300);
    assert.equal(createdJob?.spec?.backoffLimit, 0);

    const container = createdJob?.spec?.template.spec?.containers[0];
    assert.equal(container?.image, 'demo-factory-agent:latest');
    assert.deepEqual(container?.command, ['codex', 'exec', 'hello']);
    assert.equal(container?.workingDir, '/workspace');
    assert.deepEqual(container?.env, [{ name: 'OPENAI_API_KEY', value: 'sk-test' }]);
    assert.equal(container?.volumeMounts?.length, 2);
    assert.equal(container?.volumeMounts?.[1]?.readOnly, true);
    assert.equal(deletedJobName, 'agent-implement-42');
  });

  it('reports timedOut=true when Job fails with DeadlineExceeded and still deletes the Job', async () => {
    let deleted = false;

    const batchApi: K8sBatchApiLike = {
      createNamespacedJob: async ({ body }) => body,
      readNamespacedJobStatus: async () => ({ status: { failed: 1, conditions: [{ type: 'Failed', status: 'True', reason: 'DeadlineExceeded' }] } }),
      deleteNamespacedJob: async () => {
        deleted = true;
        return {};
      },
    };

    const coreApi: K8sCoreApiLike = {
      listNamespacedPod: async () => ({ items: [{ metadata: { name: 'timed-out-pod' } }] }),
      readNamespacedPodLog: async () => 'partial logs',
    };

    const runner = new KubernetesContainerRunner({ batchApi, coreApi, pollIntervalMs: 5 });
    const result = await runner.run(makeRequest({ timeoutSeconds: 10 }));

    assert.equal(result.timedOut, true);
    assert.equal(result.exitCode, 124);
    assert.equal(result.stdout, 'partial logs');
    assert.equal(deleted, true);
  });
});
