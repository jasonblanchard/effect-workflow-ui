/**
 * The workflow UI server. Add `WorkflowUi.layer` to a process that has the
 * cluster's `SqlClient` and a `WorkflowEngine`, and it serves the RPC API
 * (and the built UI, if present) on the provided `HttpServer`.
 *
 * ```ts
 * const UiLive = WorkflowUi.layer({ workflows: [OrderFulfillment, SendEmail] }).pipe(
 *   Layer.provide(NodeHttpServer.layer(createServer, { port: 3939 }))
 * )
 * ```
 *
 * Reads go straight to the cluster tables, so every execution in storage is
 * visible. Starting, interrupting and resuming go through `WorkflowEngine`
 * and need the workflow definition, so they work for the `workflows` passed
 * here. The process doesn't have to run those workflows itself: a client-only
 * cluster member can host the UI.
 */
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Duration, Effect, FileSystem, Layer, Option, Predicate, Schedule, Schema, Stream } from "effect"
import { HttpRouter, HttpServerResponse, HttpStaticServer } from "effect/http"
import { RpcSerialization, RpcServer } from "effect/rpc"
import type { Workflow } from "effect/workflow"
import { WorkflowEngine } from "effect/workflow"
import {
  ExecutionNotFound,
  InvalidPayload,
  StorageUnavailable,
  type WorkflowDefinition,
  WorkflowNotRegistered
} from "../api/Domain.ts"
import { WorkflowUiRpcs } from "../api/Rpcs.ts"
import { payloadTemplate } from "./payloadTemplate.ts"
import { WorkflowStorage } from "./WorkflowStorage.ts"

export interface Options {
  /** The workflows this server can start, interrupt and resume, and whose schemas it shows. */
  readonly workflows: ReadonlyArray<Workflow.Any>
  /** The cluster storage table prefix. Defaults to `cluster`. */
  readonly prefix?: string | undefined
  /** How often the `Watch*` streams read storage. Defaults to one second. */
  readonly pollInterval?: Duration.Input | undefined
  /** The built UI to serve. Defaults to `dist/ui` if it exists. */
  readonly staticRoot?: string | undefined
}

const emptyCounts = { Running: 0, Suspended: 0, SuspendedOnFailure: 0, Succeeded: 0, Failed: 0, Interrupted: 0 }

const jsonSchema = (schema: Schema.Top): Schema.Json => {
  try {
    const { definitions, schema: root } = Schema.toJsonSchemaDocument(schema)
    return (Object.keys(definitions).length === 0 ? root : { ...root, $defs: definitions }) as Schema.Json
  } catch {
    return null
  }
}

const storageUnavailable = (cause: unknown) =>
  new StorageUnavailable({
    message: Predicate.hasProperty(cause, "message") ? String(cause.message) : String(cause)
  })

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const Handlers = (options: Options) =>
  WorkflowUiRpcs.toLayer(Effect.gen(function*() {
    const storage = yield* WorkflowStorage
    const engine = yield* WorkflowEngine.WorkflowEngine
    const registered = new Map(
      options.workflows.map((workflow) => [workflow._tag, workflow as Workflow.AnyWithProps])
    )
    const controllable = (workflowName: string) => registered.has(workflowName)
    const interval = Duration.fromInputUnsafe(options.pollInterval ?? "1 second")

    // Emits the first read at once, then again whenever a later read differs.
    const watch = <A, E>(read: Effect.Effect<A, E>) =>
      Stream.fromEffectSchedule(read, Schedule.spaced(interval)).pipe(
        Stream.changesWith((a: A, b: A) => sameJson(a, b))
      )

    const definitions = Array.from(registered.values(), (workflow) => {
      const payloadSchema = jsonSchema(workflow.payloadSchema)
      return {
        name: workflow._tag,
        registered: true,
        payloadSchema,
        successSchema: jsonSchema(workflow.successSchema),
        errorSchema: jsonSchema(workflow.errorSchema),
        payloadTemplate: payloadTemplate(payloadSchema)
      }
    })

    const workflows = Effect.map(storage.seenWorkflows, (seen): ReadonlyArray<WorkflowDefinition> => {
      const seenByName = new Map(seen.map((workflow) => [workflow.name, workflow]))
      const known = definitions.map((definition): WorkflowDefinition => {
        const stored = seenByName.get(definition.name)
        return {
          ...definition,
          lastPayload: stored?.lastPayload ?? null,
          activityNames: stored?.activityNames ?? [],
          counts: stored?.counts ?? emptyCounts,
          total: stored?.total ?? 0,
          lastStartedAt: stored?.lastStartedAt ?? null
        }
      })
      const unknown = seen.filter((workflow) => !registered.has(workflow.name)).map((
        workflow
      ): WorkflowDefinition => ({
        ...workflow,
        registered: false,
        payloadSchema: null,
        successSchema: null,
        errorSchema: null,
        payloadTemplate: null
      }))
      return [...known, ...unknown].sort((a, b) => a.name.localeCompare(b.name))
    })

    const find = (workflowName: string) => {
      const workflow = registered.get(workflowName)
      return workflow ? Effect.succeed(workflow) : Effect.fail(new WorkflowNotRegistered({ workflowName }))
    }

    return WorkflowUiRpcs.of({
      WatchOverview: ({ limit }) =>
        watch(storage.overview({ limit: Math.min(limit, 2000), controllable })).pipe(
          Stream.mapError(storageUnavailable)
        ),
      WatchExecution: (ref) =>
        watch(storage.execution(ref, { controllable })).pipe(
          Stream.mapError(storageUnavailable),
          Stream.mapEffect(Option.match({
            onNone: () => Effect.fail(new ExecutionNotFound(ref)),
            onSome: Effect.succeed
          }))
        ),
      WatchWorkflows: () => watch(workflows).pipe(Stream.mapError(storageUnavailable)),
      WatchRunners: () => watch(storage.runners).pipe(Stream.mapError(storageUnavailable)),
      StartWorkflow: Effect.fn("WorkflowUi.StartWorkflow")(function*({ payload, workflowName }) {
        const workflow = yield* find(workflowName)
        const decoded = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(workflow.payloadSchema))(payload).pipe(
          Effect.mapError((error) => new InvalidPayload({ message: String(error.message) }))
        ) as Effect.Effect<any, InvalidPayload>
        const executionId = yield* engine.execute(workflow as any, {
          executionId: yield* workflow.executionId(decoded),
          payload: decoded,
          discard: true
        }) as Effect.Effect<string>
        return { workflowName, executionId }
      }),
      InterruptExecution: Effect.fn("WorkflowUi.InterruptExecution")(function*({ executionId, workflowName }) {
        yield* engine.interrupt(yield* find(workflowName), executionId)
      }),
      ResumeExecution: Effect.fn("WorkflowUi.ResumeExecution")(function*({ executionId, workflowName }) {
        yield* engine.resume(yield* find(workflowName), executionId)
      })
    })
  }))

/** Serves the built UI when it exists, so `vite build` output needs no second server. */
const StaticUi = (root: string | undefined) =>
  Layer.unwrap(Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const resolved = root ?? "dist/ui"
    if (!(yield* fs.exists(resolved).pipe(Effect.orElseSucceed(() => false)))) {
      return HttpRouter.add(
        "GET",
        "/",
        HttpServerResponse.text(
          "The workflow UI API is running. Build the UI with `pnpm build`, or run `pnpm dev:ui` and open the Vite URL.\n"
        )
      )
    }
    return Layer.orDie(HttpStaticServer.layer({ root: resolved, index: "index.html", spa: true }))
  })).pipe(Layer.provide([NodeFileSystem.layer, NodePath.layer]))

export const layer = (options: Options) =>
  HttpRouter.serve(
    Layer.mergeAll(
      RpcServer.layerHttp({ group: WorkflowUiRpcs, path: "/rpc", protocol: "http" }),
      StaticUi(options.staticRoot)
    ),
    { disableLogger: true }
  ).pipe(
    Layer.provide(Handlers(options)),
    Layer.provide(WorkflowStorage.layer({ prefix: options.prefix })),
    Layer.provide(RpcSerialization.layerNdjson)
  )
