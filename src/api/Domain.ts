/**
 * The shapes the server reads out of cluster storage and the UI draws.
 */
import { Schema } from "effect"

export const ExecutionStatus = Schema.Literals([
  // The run request has no reply: a runner is executing it, or will pick it up.
  "Running",
  // The run suspended on a durable clock, a deferred or a child workflow.
  "Suspended",
  // Suspended by `Workflow.SuspendOnFailure`; resume to replay.
  "SuspendedOnFailure",
  "Succeeded",
  "Failed",
  "Interrupted"
])
export type ExecutionStatus = typeof ExecutionStatus.Type

export const isTerminal = (status: ExecutionStatus) =>
  status === "Succeeded" || status === "Failed" || status === "Interrupted"

export const ExecutionRef = Schema.Struct({
  workflowName: Schema.String,
  executionId: Schema.String
})
export type ExecutionRef = typeof ExecutionRef.Type

export const ActivityStatus = Schema.Literals(["Running", "Suspended", "Succeeded", "Failed", "Interrupted"])
export type ActivityStatus = typeof ActivityStatus.Type

export const Activity = Schema.Struct({
  name: Schema.String,
  attempt: Schema.Int,
  status: ActivityStatus,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  // The encoded success value or failure cause, as stored.
  result: Schema.NullOr(Schema.Json)
})
export type Activity = typeof Activity.Type

export const Execution = Schema.Struct({
  workflowName: Schema.String,
  executionId: Schema.String,
  status: ExecutionStatus,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  parent: Schema.NullOr(ExecutionRef),
  // Activities with no stored result yet.
  runningActivities: Schema.Array(Schema.String),
  // Whether this server can start, interrupt and resume this workflow.
  controllable: Schema.Boolean
})
export type Execution = typeof Execution.Type

export const StatusCounts = Schema.Struct({
  Running: Schema.Int,
  Suspended: Schema.Int,
  SuspendedOnFailure: Schema.Int,
  Succeeded: Schema.Int,
  Failed: Schema.Int,
  Interrupted: Schema.Int
})
export type StatusCounts = typeof StatusCounts.Type

export const Overview = Schema.Struct({
  // Newest first, capped by the request's limit.
  executions: Schema.Array(Execution),
  // Over every stored execution, not only the listed ones.
  counts: StatusCounts,
  total: Schema.Int
})
export type Overview = typeof Overview.Type

export const TimelineEvent = Schema.Struct({
  at: Schema.Number,
  kind: Schema.Literals([
    "Started",
    "ActivityStarted",
    "ActivityCompleted",
    "ActivityFailed",
    "ChildStarted",
    "ChildCompleted",
    "ClockScheduled",
    "ClockFired",
    "DeferredCompleted",
    "InterruptRequested",
    "Suspended",
    "Completed",
    "Failed",
    "Interrupted"
  ]),
  label: Schema.String,
  detail: Schema.NullOr(Schema.String)
})
export type TimelineEvent = typeof TimelineEvent.Type

export const Clock = Schema.Struct({
  name: Schema.String,
  wakeUp: Schema.Number,
  fired: Schema.Boolean
})

export const Deferred = Schema.Struct({
  name: Schema.String,
  at: Schema.Number,
  exit: Schema.Json
})

// One node of the workflow tree an execution belongs to.
export const TreeNode = Schema.Struct({
  workflowName: Schema.String,
  executionId: Schema.String,
  status: ExecutionStatus,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  parent: Schema.NullOr(ExecutionRef),
  depth: Schema.Int,
  activities: Schema.Array(Activity)
})
export type TreeNode = typeof TreeNode.Type

export const ExecutionDetail = Schema.Struct({
  execution: Execution,
  payload: Schema.Json,
  // The encoded exit of a finished run, or the cause of a failed suspension.
  result: Schema.NullOr(Schema.Json),
  activities: Schema.Array(Activity),
  clocks: Schema.Array(Clock),
  deferreds: Schema.Array(Deferred),
  timeline: Schema.Array(TimelineEvent),
  // The whole tree from the root ancestor down, in depth-first order.
  tree: Schema.Array(TreeNode)
})
export type ExecutionDetail = typeof ExecutionDetail.Type

export const WorkflowDefinition = Schema.Struct({
  name: Schema.String,
  // Registered with this server, so its schemas are known and it can be started.
  registered: Schema.Boolean,
  payloadSchema: Schema.NullOr(Schema.Json),
  successSchema: Schema.NullOr(Schema.Json),
  errorSchema: Schema.NullOr(Schema.Json),
  // A payload that matches the schema's shape, to edit before starting.
  payloadTemplate: Schema.NullOr(Schema.Json),
  // The payload of the most recent execution, for workflows seen only in storage.
  lastPayload: Schema.NullOr(Schema.Json),
  activityNames: Schema.Array(Schema.String),
  counts: StatusCounts,
  total: Schema.Int,
  lastStartedAt: Schema.NullOr(Schema.Number)
})
export type WorkflowDefinition = typeof WorkflowDefinition.Type

export const Runner = Schema.Struct({
  address: Schema.String,
  machineId: Schema.Int,
  groups: Schema.Array(Schema.String),
  weight: Schema.Number,
  healthy: Schema.Boolean,
  lastHeartbeat: Schema.NullOr(Schema.Number),
  shards: Schema.Int
})
export type Runner = typeof Runner.Type

export const Runners = Schema.Struct({
  runners: Schema.Array(Runner),
  totalShards: Schema.Int,
  // Requests stored but not yet picked up by a runner.
  unprocessedMessages: Schema.Int
})
export type Runners = typeof Runners.Type

export class WorkflowNotRegistered extends Schema.TaggedError<WorkflowNotRegistered>()("WorkflowNotRegistered", {
  workflowName: Schema.String
}) {}

export class InvalidPayload extends Schema.TaggedError<InvalidPayload>()("InvalidPayload", {
  message: Schema.String
}) {}

export class ExecutionNotFound extends Schema.TaggedError<ExecutionNotFound>()("ExecutionNotFound", {
  workflowName: Schema.String,
  executionId: Schema.String
}) {}

export class StorageUnavailable extends Schema.TaggedError<StorageUnavailable>()("StorageUnavailable", {
  message: Schema.String
}) {}
