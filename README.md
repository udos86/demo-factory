# Demo Software Factory

Local, event-driven software factory running headless coding agents inside ephemeral containers orchestrated by Temporal and observed with OpenTelemetry + Grafana.

For architecture decisions and the 4-phase roadmap, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Prerequisites
- Node.js 26+ (native TypeScript, ESM, no build step)
- Docker Desktop (for Temporal, Grafana `otel-lgtm`, and `DockerContainerRunner`)
- Optional: single-node Kubernetes cluster (for `KubernetesContainerRunner`)

## Quick Start

1. **Install dependencies & build the agent base image:**
   ```bash
   npm install
   docker build -f infra/Dockerfile.agent -t demo-factory-agent:latest .
   ```

2. **Start Temporal + Grafana (`otel-lgtm`):**
   ```bash
   docker compose -f infra/docker-compose.yml up -d
   ```
   - Temporal Web UI: http://localhost:8233
   - Grafana UI: http://localhost:3000 (`admin` / `admin`)

3. **Start the worker & trigger a task:**
   ```bash
   npm run worker
   npm run client -- issue-1 "Describe the task here"
   ```

## Scripts
- `npm run typecheck` — TypeScript check (`tsc --noEmit`)
- `npm test` — Run all unit & Temporal workflow tests (`node --test`)
- `npm run worker` — Start the Temporal worker (loads `.env` if present)
- `npm run client -- <taskId> <taskPrompt>` — Start an `implementTaskWorkflow` run

## Environment Variables
| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `FACTORY_RUNNER` | `docker` | Container backend: `docker` or `k8s` |
| `FACTORY_TARGET_REPO` | — | Path to the target Git repository agents work on (required unless `repoRoot` is passed to the workflow) |
| `FACTORY_WORKSPACES_DIR` | `<target-repo>/../workspaces` | Optional directory where isolated per-task Git worktrees are created |
| `FACTORY_AGENT_IMAGE` | `demo-factory-agent:latest` | Default image when an agent YAML omits `image` |
| `FACTORY_K8S_NAMESPACE` | `demo-factory` | Target namespace for `KubernetesContainerRunner` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:4318` | OTLP HTTP endpoint for traces and metrics |
| `OTEL_SERVICE_NAME` | `demo-factory` | Default OTEL service name |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GITHUB_TOKEN` | — | Provider API keys resolved via `envSecretRef` in `registry/*.yaml` |

## Kubernetes Setup (Optional)
Apply the namespace and RBAC manifest before running with `FACTORY_RUNNER=k8s`:
```bash
kubectl apply -f infra/k8s/namespace-rbac.yaml
```
