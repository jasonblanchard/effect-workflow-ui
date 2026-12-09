/**
 * The RPC contract between the workflow UI server and the browser. The
 * `Watch*` RPCs are streams: the server emits a new value whenever what it
 * reads from cluster storage changes.
 */
import { Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"
import {
  ExecutionDetail,
  ExecutionNotFound,
  ExecutionRef,
  InvalidPayload,
  Overview,
  Runners,
  StorageUnavailable,
  WorkflowDefinition,
  WorkflowNotRegistered
} from "./Domain.ts"

export class WorkflowUiRpcs extends RpcGroup.make(
  Rpc.make("WatchOverview", {
    payload: { limit: Schema.Int },
    success: Overview,
    error: StorageUnavailable,
    stream: true
  }),
  Rpc.make("WatchExecution", {
    payload: ExecutionRef.fields,
    success: ExecutionDetail,
    error: Schema.Union([ExecutionNotFound, StorageUnavailable]),
    stream: true
  }),
  Rpc.make("WatchWorkflows", {
    success: Schema.Array(WorkflowDefinition),
    error: StorageUnavailable,
    stream: true
  }),
  Rpc.make("WatchRunners", {
    success: Runners,
    error: StorageUnavailable,
    stream: true
  }),
  Rpc.make("StartWorkflow", {
    payload: { workflowName: Schema.String, payload: Schema.Json },
    success: ExecutionRef,
    error: Schema.Union([WorkflowNotRegistered, InvalidPayload])
  }),
  Rpc.make("InterruptExecution", {
    payload: ExecutionRef.fields,
    error: WorkflowNotRegistered
  }),
  Rpc.make("ResumeExecution", {
    payload: ExecutionRef.fields,
    error: WorkflowNotRegistered
  })
) {}
