/**
 * Single-node Kubernetes `ContainerRunner` implementation backed by `@kubernetes/client-node` Jobs.
 */
import { BatchV1Api, CoreV1Api, KubeConfig, type V1Job, type V1PodList, type V1Volume, type V1VolumeMount } from '@kubernetes/client-node';
import { sanitizeContainerName, type ContainerRunRequest, type ContainerRunResult, type ContainerRunner } from './interface.ts';

export interface K8sBatchApiLike {
  createNamespacedJob(param: { namespace: string; body: V1Job }): Promise<V1Job>;
  readNamespacedJobStatus(param: { name: string; namespace: string }): Promise<V1Job>;
  deleteNamespacedJob(param: { name: string; namespace: string; propagationPolicy?: string }): Promise<unknown>;
}

export interface K8sCoreApiLike {
  listNamespacedPod(param: { namespace: string; labelSelector?: string }): Promise<V1PodList>;
  readNamespacedPodLog(param: { name: string; namespace: string; container?: string }): Promise<string>;
}

export interface KubernetesRunnerOptions {
  namespace?: string;
  serviceAccountName?: string;
  pollIntervalMs?: number;
  batchApi?: K8sBatchApiLike;
  coreApi?: K8sCoreApiLike;
}

const DEFAULT_NAMESPACE = 'demo-factory';
const DEFAULT_SERVICE_ACCOUNT = 'factory-runner';
const DEFAULT_POLL_INTERVAL_MS = 500;
const AGENT_CONTAINER_NAME = 'agent';

/** Delays execution for the given number of milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes ephemeral Kubernetes Jobs (`ttlSecondsAfterFinished: 0`, `backoffLimit: 0`, `activeDeadlineSeconds`).
 * Maps `DeadlineExceeded` to `exitCode: 124` / `timedOut: true` and deletes the Job in `finally`.
 */
export class KubernetesContainerRunner implements ContainerRunner {
  private readonly namespace: string;
  private readonly serviceAccountName: string;
  private readonly pollIntervalMs: number;
  private readonly batchApi: K8sBatchApiLike;
  private readonly coreApi: K8sCoreApiLike;

  constructor(options: KubernetesRunnerOptions = {}) {
    this.namespace = options.namespace ?? DEFAULT_NAMESPACE;
    this.serviceAccountName = options.serviceAccountName ?? DEFAULT_SERVICE_ACCOUNT;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

    if (options.batchApi && options.coreApi) {
      this.batchApi = options.batchApi;
      this.coreApi = options.coreApi;
    } else {
      const kubeConfig = new KubeConfig();
      kubeConfig.loadFromDefault();
      this.batchApi = options.batchApi ?? kubeConfig.makeApiClient(BatchV1Api);
      this.coreApi = options.coreApi ?? kubeConfig.makeApiClient(CoreV1Api);
    }
  }

  async run(request: ContainerRunRequest): Promise<ContainerRunResult> {
    const startedAt = Date.now();
    const jobName = sanitizeContainerName(request.name);
    const volumes: V1Volume[] = [];
    const volumeMounts: V1VolumeMount[] = [];

    request.mounts.forEach((mount, index) => {
      const volumeName = `mount-${index}`;
      volumes.push({ name: volumeName, hostPath: { path: mount.hostPath } });
      volumeMounts.push({ name: volumeName, mountPath: mount.containerPath, ...(mount.readOnly ? { readOnly: true } : {}) });
    });

    const job: V1Job = {
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: { name: jobName, namespace: this.namespace, labels: { 'app.kubernetes.io/managed-by': 'demo-factory' } },
      spec: {
        ttlSecondsAfterFinished: 0,
        activeDeadlineSeconds: Math.ceil(request.timeoutSeconds),
        backoffLimit: 0,
        template: {
          metadata: { labels: { 'job-name': jobName } },
          spec: {
            serviceAccountName: this.serviceAccountName,
            restartPolicy: 'Never',
            volumes,
            containers: [
              {
                name: AGENT_CONTAINER_NAME,
                image: request.image,
                command: request.command,
                workingDir: request.workingDir,
                env: Object.entries(request.env).map(([name, value]) => ({ name, value })),
                volumeMounts,
              },
            ],
          },
        },
      },
    };

    await this.batchApi.createNamespacedJob({ namespace: this.namespace, body: job });

    try {
      const { succeeded, timedOut } = await this.waitForJobCompletion(jobName, request.timeoutSeconds);
      const { logs, podExitCode } = await this.collectPodOutcome(jobName);
      const exitCode = timedOut ? 124 : succeeded ? 0 : (podExitCode ?? 1);

      return { exitCode, stdout: logs, stderr: '', timedOut, durationMs: Date.now() - startedAt };
    } finally {
      try {
        await this.batchApi.deleteNamespacedJob({ name: jobName, namespace: this.namespace, propagationPolicy: 'Background' });
      } catch {
        // Job may have already been removed by TTL controller.
      }
    }
  }

  /** Polls Job status until it succeeds, fails, or exceeds the safety deadline. */
  private async waitForJobCompletion(jobName: string, timeoutSeconds: number): Promise<{ succeeded: boolean; timedOut: boolean }> {
    const safetyDeadlineMs = Date.now() + (timeoutSeconds + 30) * 1000;

    while (Date.now() < safetyDeadlineMs) {
      const statusResponse = await this.batchApi.readNamespacedJobStatus({ name: jobName, namespace: this.namespace });
      const status = statusResponse.status;

      if ((status?.succeeded ?? 0) > 0) {
        return { succeeded: true, timedOut: false };
      }

      if ((status?.failed ?? 0) > 0) {
        const timedOut = Boolean(status?.conditions?.some((condition) => condition.reason === 'DeadlineExceeded'));
        return { succeeded: false, timedOut };
      }

      await sleep(this.pollIntervalMs);
    }

    return { succeeded: false, timedOut: true };
  }

  /** Fetches logs and terminated exit code from the Job's pod on a best-effort basis. */
  private async collectPodOutcome(jobName: string): Promise<{ logs: string; podExitCode: number | undefined }> {
    try {
      const pods = await this.coreApi.listNamespacedPod({ namespace: this.namespace, labelSelector: `job-name=${jobName}` });
      const pod = pods.items[0];
      const podName = pod?.metadata?.name;
      if (!podName) {
        return { logs: '', podExitCode: undefined };
      }

      const podExitCode = pod.status?.containerStatuses?.[0]?.state?.terminated?.exitCode;
      const logs = await this.coreApi.readNamespacedPodLog({ name: podName, namespace: this.namespace, container: AGENT_CONTAINER_NAME });
      return { logs, podExitCode };
    } catch {
      return { logs: '', podExitCode: undefined };
    }
  }
}
