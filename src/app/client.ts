/**
 * The RPC client and the queries and Commands derived from it. The `Watch*`
 * queries are stream queries: each element the server pushes replaces the
 * cached value, and `UiRpc.StreamService` reconnects when the stream drops.
 */
import { Context, Layer } from "effect"
import { RpcClient, type RpcClientError, RpcSerialization } from "effect/rpc"
import { UiRpc } from "effect/ui"
import { WorkflowUiRpcs } from "../api/Rpcs.ts"

export class WorkflowUiClient extends Context.Service<
  WorkflowUiClient,
  RpcClient.FromGroup<typeof WorkflowUiRpcs, RpcClientError.RpcClientError>
>()("effect-workflow-ui/app/WorkflowUiClient") {
  // Requires an `HttpClient`, which the entry module provides.
  static readonly layer = Layer.effect(WorkflowUiClient, RpcClient.make(WorkflowUiRpcs)).pipe(
    Layer.provide(RpcClient.layerProtocolHttp({ url: "/rpc" })),
    Layer.provide(RpcSerialization.layerNdjson)
  )
}

const target = { group: WorkflowUiRpcs, client: WorkflowUiClient } as const

export class WatchOverview extends UiRpc.StreamService<WatchOverview>()("workflows/WatchOverview", {
  ...target,
  tag: "WatchOverview"
}) {}

export class WatchExecution extends UiRpc.StreamService<WatchExecution>()("workflows/WatchExecution", {
  ...target,
  tag: "WatchExecution"
}) {}

export class WatchWorkflows extends UiRpc.StreamService<WatchWorkflows>()("workflows/WatchWorkflows", {
  ...target,
  tag: "WatchWorkflows"
}) {}

export class WatchRunners extends UiRpc.StreamService<WatchRunners>()("workflows/WatchRunners", {
  ...target,
  tag: "WatchRunners"
}) {}

export class StartWorkflow extends UiRpc.CommandService<StartWorkflow>()("workflows/StartWorkflow", {
  ...target,
  tag: "StartWorkflow"
}) {}

export class InterruptExecution extends UiRpc.CommandService<InterruptExecution>()("workflows/InterruptExecution", {
  ...target,
  tag: "InterruptExecution"
}) {}

export class ResumeExecution extends UiRpc.CommandService<ResumeExecution>()("workflows/ResumeExecution", {
  ...target,
  tag: "ResumeExecution"
}) {}

/** Every query and Command layer, over one shared client. */
export const ClientLive = Layer.mergeAll(
  WatchOverview.layer,
  WatchExecution.layer,
  WatchWorkflows.layer,
  WatchRunners.layer,
  StartWorkflow.layer,
  InterruptExecution.layer,
  ResumeExecution.layer
).pipe(Layer.provide(WorkflowUiClient.layer))
