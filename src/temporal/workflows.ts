import { proxyActivities } from "@temporalio/workflow";
import type * as activities from "./activities.ts";

const { executeDummyTask } = proxyActivities<typeof activities>({ startToCloseTimeout: "1 minute" });

export async function dummyWorkflow(input: activities.DummyTaskInput): Promise<activities.DummyTaskResult> {
  return executeDummyTask(input);
}
