/**
 * Local `ContainerRunner` implementation backed by Docker (`dockerode`).
 */
import Docker from 'dockerode';
import { sanitizeContainerName, type ContainerRunRequest, type ContainerRunResult, type ContainerRunner } from './interface.ts';

export interface DockerContainerLike {
  start(): Promise<unknown>;
  wait(): Promise<{ StatusCode?: number }>;
  logs(options: { stdout: boolean; stderr: boolean; follow: false }): Promise<Buffer | string>;
  kill(): Promise<unknown>;
  remove(options?: { force?: boolean }): Promise<unknown>;
}

export interface DockerClientLike {
  createContainer(options: Docker.ContainerCreateOptions): Promise<DockerContainerLike>;
}

/** Demultiplexes Docker's 8-byte framed log stream into separate stdout and stderr strings. */
function demuxDockerLogs(raw: Buffer | string): { stdout: string; stderr: string } {
  if (typeof raw === 'string') {
    return { stdout: raw, stderr: '' };
  }
  if (raw.length < 8) {
    return { stdout: raw.toString('utf8'), stderr: '' };
  }

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let offset = 0;

  while (offset + 8 <= raw.length) {
    const streamType = raw.readUInt8(offset);
    const padding1 = raw.readUInt8(offset + 1);
    const padding2 = raw.readUInt8(offset + 2);
    const padding3 = raw.readUInt8(offset + 3);
    const payloadLength = raw.readUInt32BE(offset + 4);

    if ((streamType !== 1 && streamType !== 2) || padding1 !== 0 || padding2 !== 0 || padding3 !== 0 || offset + 8 + payloadLength > raw.length) {
      return { stdout: raw.toString('utf8'), stderr: '' };
    }

    const chunk = raw.subarray(offset + 8, offset + 8 + payloadLength);
    if (streamType === 1) {
      stdoutChunks.push(chunk);
    } else {
      stderrChunks.push(chunk);
    }
    offset += 8 + payloadLength;
  }

  return {
    stdout: Buffer.concat(stdoutChunks).toString('utf8'),
    stderr: Buffer.concat(stderrChunks).toString('utf8'),
  };
}

/**
 * Executes ephemeral containers via the Docker Engine API.
 * Enforces `timeoutSeconds` (returning `exitCode: 124` and `timedOut: true` on expiry) and always force-removes the container in `finally`.
 */
export class DockerContainerRunner implements ContainerRunner {
  private readonly docker: DockerClientLike;

  constructor(docker: DockerClientLike = new Docker()) {
    this.docker = docker;
  }

  async run(request: ContainerRunRequest): Promise<ContainerRunResult> {
    const startedAt = Date.now();
    const containerName = sanitizeContainerName(request.name);
    const binds = request.mounts.map((mount) => `${mount.hostPath}:${mount.containerPath}${mount.readOnly ? ':ro' : ''}`);
    const env = Object.entries(request.env).map(([key, value]) => `${key}=${value}`);

    const container = await this.docker.createContainer({
      name: containerName,
      Image: request.image,
      Cmd: request.command,
      Env: env,
      WorkingDir: request.workingDir,
      Tty: false,
      HostConfig: { Binds: binds },
    });

    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;

    try {
      await container.start();

      const waitOutcome = await new Promise<{ statusCode: number; timedOut: boolean }>((resolve, reject) => {
        timer = setTimeout(async () => {
          timedOut = true;
          try {
            await container.kill();
          } catch {
            // Container may have already exited.
          }
          resolve({ statusCode: 124, timedOut: true });
        }, request.timeoutSeconds * 1000);

        container.wait().then((res) => {
          if (!timedOut) {
            resolve({ statusCode: res.StatusCode ?? 1, timedOut: false });
          }
        }).catch((error: unknown) => {
          if (!timedOut) {
            reject(error);
          }
        });
      });

      const rawLogs = await container.logs({ stdout: true, stderr: true, follow: false });
      const { stdout, stderr } = demuxDockerLogs(rawLogs);

      return {
        exitCode: waitOutcome.statusCode,
        stdout,
        stderr,
        timedOut: waitOutcome.timedOut,
        durationMs: Date.now() - startedAt,
      };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
      try {
        await container.remove({ force: true });
      } catch {
        // Best-effort cleanup if container was already removed.
      }
    }
  }
}
