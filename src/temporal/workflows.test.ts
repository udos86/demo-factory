import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { Span, SpanOptions, Tracer } from "@opentelemetry/api";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { executeDummyTask } from "./activities.ts";
import type { dummyWorkflow } from "./workflows.ts";

function createRecordingTracer() {
  const recordedSpans: Array<{ name: string; attributes: Record<string, unknown>; ended: boolean }> = [];

  const tracer = {
    startActiveSpan(name: string, fnOrOptions: unknown, maybeFn?: unknown) {
      const fn = typeof fnOrOptions === "function" ? fnOrOptions : maybeFn;
      const record = { name, attributes: {} as Record<string, unknown>, ended: false };
      recordedSpans.push(record);

      const span = {
        setAttribute(key: string, value: unknown) {
          record.attributes[key] = value;
          return span;
        },
        setAttributes(attrs: Record<string, unknown>) {
          Object.assign(record.attributes, attrs);
          return span;
        },
        setStatus() {
          return span;
        },
        recordException() {
          return span;
        },
        end() {
          record.ended = true;
        },
      } as unknown as Span;

      return (fn as (s: Span, opts?: SpanOptions) => unknown)(span);
    },
  } as unknown as Tracer;

  return { tracer, recordedSpans };
}

describe("dummy Temporal activity", () => {
  it("executes the dummy activity and emits an OTEL span", async () => {
    const { tracer, recordedSpans } = createRecordingTracer();

    const result = await executeDummyTask({ name: "phase-1" }, tracer);

    assert.equal(result.message, "Factory Phase 1 task completed for phase-1");
    assert.equal(result.taskName, "phase-1");
    assert.equal(recordedSpans.length, 1);
    assert.equal(recordedSpans[0]?.name, "factory.dummy_task");
    assert.equal(recordedSpans[0]?.attributes["factory.task.name"], "phase-1");
    assert.equal(recordedSpans[0]?.ended, true);
  });

  it("rejects empty task names in the activity", async () => {
    const { tracer } = createRecordingTracer();

    await assert.rejects(executeDummyTask({ name: "   " }, tracer), /Task name must not be empty/);
  });
});

describe("dummy Temporal workflow", () => {
  let testEnv: TestWorkflowEnvironment;

  before(async () => {
    testEnv = await TestWorkflowEnvironment.createLocal();
  });

  after(async () => {
    await testEnv?.teardown();
  });

  it("executes dummyWorkflow end-to-end via TestWorkflowEnvironment", async () => {
    const taskQueue = "test-software-factory";
    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue,
      workflowsPath: fileURLToPath(new URL("./workflows.ts", import.meta.url)),
      activities: { executeDummyTask },
    });

    const result = await worker.runUntil(
      testEnv.client.workflow.execute<typeof dummyWorkflow>("dummyWorkflow", {
        taskQueue,
        workflowId: `test-dummy-workflow-${randomUUID()}`,
        args: [{ name: "hello-factory" }],
      }),
    );

    assert.deepEqual(result, { taskName: "hello-factory", message: "Factory Phase 1 task completed for hello-factory" });
  });
});
