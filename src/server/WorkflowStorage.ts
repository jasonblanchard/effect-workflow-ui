/**
 * Reads workflow state straight out of the cluster's SQL message storage.
 *
 * `ClusterWorkflowEngine` models every workflow as an entity of type
 * `Workflow/<name>` whose id is the execution id. Its persisted requests are
 * the workflow's history:
 *
 * - `run`: the execution itself. Its reply is the workflow `Result`
 *   (`Complete` or `Suspended`); no reply means a run is in progress.
 * - `activity`: one request per activity attempt, replied with its result.
 * - `deferred`: a completed `DurableDeferred` (including clock wake-ups and
 *   the interrupt signal).
 * - `resume`: a wake-up, sent when a child workflow finishes.
 * - `parent`: a parent registered for a completion wake.
 *
 * A child's `run` payload carries its parent under `payloadParentKey`, which
 * is how the tree is rebuilt. Durable clocks are requests to the
 * `Workflow/-/DurableClock` entity with the same execution id.
 *
 * Everything here is read-only.
 */
import { Context, Effect, Layer, Option, Predicate, Schema } from "effect"
import { Snowflake } from "effect/cluster"
import { SqlClient, type SqlError } from "effect/sql"
import type {
  Activity,
  ActivityStatus,
  Execution,
  ExecutionDetail,
  ExecutionRef,
  ExecutionStatus,
  Overview,
  Runners,
  StatusCounts,
  TimelineEvent,
  TreeNode
} from "../api/Domain.ts"
import { isTerminal } from "../api/Domain.ts"

const payloadParentKey = "~effect/cluster/ClusterWorkflowEngine/payloadParentKey"
const clockEntityType = "Workflow/-/DurableClock"
const interruptSignal = "Workflow/InterruptSignal"
const workflowPrefix = "Workflow/"

const Json = Schema.fromJsonString(Schema.Json)
const decodeJson = Schema.decodeUnknownOption(Json)
const parseJson = (text: string | null | undefined): Schema.Json =>
  Predicate.isString(text) ? Option.getOrNull(decodeJson(text)) : null

const get = (value: unknown, ...path: ReadonlyArray<string | number>): unknown => {
  let current = value
  for (const key of path) {
    if (!Predicate.isObjectOrArray(current)) return undefined
    current = (current as Record<string | number, SqlError.SqlError>)[key]
  }
  return current
}

const timestamp = (id: string): number => Snowflake.timestamp(Snowflake.Snowflake(id))

const emptyCounts = (): Record<ExecutionStatus, number> => ({
  Running: 0,
  Suspended: 0,
  SuspendedOnFailure: 0,
  Succeeded: 0,
  Failed: 0,
  Interrupted: 0
})

/** The status a `run` reply stands for. `null` is no reply. */
const runStatus = (reply: Schema.Json): ExecutionStatus => {
  if (reply === null) return "Running"
  if (get(reply, "_tag") !== "Success") return "Failed"
  const result = get(reply, "value")
  if (get(result, "_tag") === "Suspended") {
    return get(result, "failed") === true ? "SuspendedOnFailure" : "Suspended"
  }
  if (get(result, "exit", "_tag") === "Success") return "Succeeded"
  return get(result, "exit", "cause", 0, "_tag") === "Interrupt" ? "Interrupted" : "Failed"
}

const activityStatus = (reply: Schema.Json): ActivityStatus => {
  const status = runStatus(reply)
  return status === "SuspendedOnFailure" ? "Suspended" : status
}

/** The part of a reply worth showing: the success value or the failure cause. */
const replyResult = (reply: Schema.Json): Schema.Json => {
  if (reply === null) return null
  if (get(reply, "_tag") !== "Success") return (get(reply, "cause") ?? null) as Schema.Json
  const result = get(reply, "value")
  if (get(result, "_tag") === "Suspended") return (get(result, "cause") ?? null) as Schema.Json
  const exit = get(result, "exit")
  return (get(exit, "_tag") === "Success" ? get(exit, "value") : get(exit, "cause")) as Schema.Json ?? null
}

const parentOf = (payload: Schema.Json): ExecutionRef | null => {
  const parent = get(payload, payloadParentKey)
  const workflowName = get(parent, "workflowName")
  const executionId = get(parent, "executionId")
  return Predicate.isString(workflowName) && Predicate.isString(executionId) ? { workflowName, executionId } : null
}

const withoutParent = (payload: Schema.Json): Schema.Json => {
  if (!Predicate.isObject(payload)) return payload
  const { [payloadParentKey]: _, ...rest } = payload as Record<string, Schema.Json>
  return rest
}

interface RunRow {
  readonly id: string
  readonly entity_type: string
  readonly entity_id: string
  readonly payload: string | null
  readonly reply_id: string | null
  readonly reply_payload: string | null
}

interface MessageRow extends RunRow {
  readonly tag: string
  readonly processed: number | boolean
  readonly deliver_at: number | string | null
}

const toDateMillis = (value: unknown): number | null => {
  if (value instanceof Date) return value.getTime()
  if (Predicate.isNumber(value)) return value
  if (Predicate.isString(value)) {
    // SQLite stores `CURRENT_TIMESTAMP` as UTC without a zone.
    const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`
    const millis = Date.parse(iso)
    return Number.isNaN(millis) ? null : millis
  }
  return null
}

export interface SeenWorkflow {
  readonly name: string
  readonly counts: StatusCounts
  readonly total: number
  readonly lastStartedAt: number | null
  readonly lastPayload: Schema.Json
  readonly activityNames: ReadonlyArray<string>
}

export class WorkflowStorage extends Context.Service<WorkflowStorage, {
  /** The newest executions and the status counts over all of them. */
  readonly overview: (options: {
    readonly limit: number
    readonly controllable: (workflowName: string) => boolean
  }) => Effect.Effect<Overview, SqlError.SqlError>
  /** One execution with its history and tree, or `None` if it isn't stored. */
  readonly execution: (ref: ExecutionRef, options: {
    readonly controllable: (workflowName: string) => boolean
  }) => Effect.Effect<Option.Option<ExecutionDetail>, SqlError.SqlError>
  /** Every workflow name that appears in storage. */
  readonly seenWorkflows: Effect.Effect<ReadonlyArray<SeenWorkflow>, SqlError.SqlError>
  readonly runners: Effect.Effect<Runners, SqlError.SqlError>
}>()("effect-workflow-ui/server/WorkflowStorage") {
  static readonly layer = (options?: { readonly prefix?: string | undefined }) =>
    Layer.effect(WorkflowStorage, make(options?.prefix ?? "cluster"))
}

const make = Effect.fnUntraced(function*(prefix: string) {
  const sql = yield* SqlClient.SqlClient
  const messages = sql(`${prefix}_messages`)
  const replies = sql(`${prefix}_replies`)
  const runnersTable = sql(`${prefix}_runners`)
  const locks = sql(`${prefix}_locks`)

  // Snowflakes don't fit a JS number, so ids are read as text.
  const text = sql.literal(sql.onDialectOrElse({ mysql: () => "CHAR", orElse: () => "TEXT" }))
  const requestKind = sql.literal("0")
  const withExit = sql.literal("0")
  const runSelect = sql`
    SELECT CAST(m.id AS ${text}) AS id, m.entity_type, m.entity_id, m.payload,
      CAST(r.id AS ${text}) AS reply_id, r.payload AS reply_payload
    FROM ${messages} m
    LEFT JOIN ${replies} r ON r.request_id = m.id AND r.kind = ${withExit}
  `
  const isWorkflowRun = sql`
    m.kind = ${requestKind} AND m.tag = 'run'
    AND m.entity_type LIKE ${`${workflowPrefix}%`} AND m.entity_type <> ${clockEntityType}
  `

  // The same classification as `runStatus`, on the stored JSON text.
  const completePrefix = `{"_tag":"Success","value":{"_tag":"Complete","exit":`
  const statusCase = sql`
    CASE
      WHEN r.id IS NULL THEN 'Running'
      WHEN r.payload LIKE ${`{"_tag":"Success","value":{"_tag":"Suspended"%"failed":true%`} THEN 'SuspendedOnFailure'
      WHEN r.payload LIKE ${`{"_tag":"Success","value":{"_tag":"Suspended"%`} THEN 'Suspended'
      WHEN r.payload LIKE ${`${completePrefix}{"_tag":"Success"%`} THEN 'Succeeded'
      WHEN r.payload LIKE ${`${completePrefix}{"_tag":"Failure","cause":[{"_tag":"Interrupt"%`} THEN 'Interrupted'
      ELSE 'Failed'
    END
  `

  const workflowName = (entityType: string) => entityType.slice(workflowPrefix.length)

  const toExecution = (
    row: RunRow,
    runningActivities: ReadonlyArray<string>,
    controllable: (workflowName: string) => boolean
  ): Execution => {
    const status = runStatus(parseJson(row.reply_payload))
    const name = workflowName(row.entity_type)
    return {
      workflowName: name,
      executionId: row.entity_id,
      status,
      startedAt: timestamp(row.id),
      endedAt: isTerminal(status) && row.reply_id !== null ? timestamp(row.reply_id) : null,
      parent: parentOf(parseJson(row.payload)),
      runningActivities: isTerminal(status) ? [] : runningActivities,
      controllable: controllable(name)
    }
  }

  const statusCounts = sql<{ entity_type: string; status: ExecutionStatus; n: number | string; last_id: string }>`
    SELECT m.entity_type, ${statusCase} AS status, COUNT(*) AS n, CAST(MAX(m.id) AS ${text}) AS last_id
    FROM ${messages} m
    LEFT JOIN ${replies} r ON r.request_id = m.id AND r.kind = ${withExit}
    WHERE ${isWorkflowRun}
    GROUP BY m.entity_type, ${statusCase}
  `

  const runningActivities = sql<{ entity_type: string; entity_id: string; payload: string | null }>`
    SELECT m.entity_type, m.entity_id, m.payload
    FROM ${messages} m
    LEFT JOIN ${replies} r ON r.request_id = m.id AND r.kind = ${withExit}
    WHERE m.kind = ${requestKind} AND m.tag = 'activity' AND r.id IS NULL
  `.pipe(Effect.map((rows) => {
    const byExecution = new Map<string, Array<string>>()
    for (const row of rows) {
      const name = get(parseJson(row.payload), "name")
      if (!Predicate.isString(name)) continue
      const key = `${row.entity_type}/${row.entity_id}`
      const names = byExecution.get(key)
      if (names) names.push(name)
      else byExecution.set(key, [name])
    }
    return byExecution
  }))

  const overview: WorkflowStorage["Service"]["overview"] = Effect.fn("WorkflowStorage.overview")(
    function*({ controllable, limit }) {
      const rows = yield* sql<RunRow>`
        ${runSelect} WHERE ${isWorkflowRun} ORDER BY m.id DESC LIMIT ${sql.literal(String(Math.max(1, limit | 0)))}
      `
      const running = yield* runningActivities
      const counts = emptyCounts()
      let total = 0
      for (const row of yield* statusCounts) {
        counts[row.status] += Number(row.n)
        total += Number(row.n)
      }
      return {
        executions: rows.map((row) =>
          toExecution(row, running.get(`${row.entity_type}/${row.entity_id}`) ?? [], controllable)
        ),
        counts,
        total
      }
    }
  )

  const entityMessages = (entityType: string, entityId: string) =>
    sql<MessageRow>`
      SELECT CAST(m.id AS ${text}) AS id, m.entity_type, m.entity_id, m.tag, m.payload, m.processed, m.deliver_at,
        CAST(r.id AS ${text}) AS reply_id, r.payload AS reply_payload
      FROM ${messages} m
      LEFT JOIN ${replies} r ON r.request_id = m.id AND r.kind = ${withExit}
      WHERE m.entity_type = ${entityType} AND m.entity_id = ${entityId} AND m.kind = ${requestKind}
      ORDER BY m.id
    `

  const childRuns = (parent: ExecutionRef) =>
    sql<RunRow>`
      ${runSelect}
      WHERE ${isWorkflowRun} AND m.payload LIKE ${`%"executionId":"${parent.executionId.replace(/[%_\\]/g, "")}"%`}
      ORDER BY m.id
    `.pipe(Effect.map((rows) =>
      rows.filter((row) => {
        const ref = parentOf(parseJson(row.payload))
        return ref !== null && ref.workflowName === parent.workflowName && ref.executionId === parent.executionId
      })
    ))

  const toActivities = (rows: ReadonlyArray<MessageRow>, terminal: boolean): Array<Activity> =>
    rows.filter((row) => row.tag === "activity").map((row) => {
      const payload = parseJson(row.payload)
      const reply = parseJson(row.reply_payload)
      const status = activityStatus(reply)
      return {
        name: String(get(payload, "name") ?? "unknown"),
        attempt: Number(get(payload, "attempt") ?? 1),
        // An attempt left without a result when its workflow ended was cut short.
        status: status === "Running" && terminal ? "Interrupted" : status,
        startedAt: timestamp(row.id),
        endedAt: row.reply_id !== null && status !== "Suspended" ? timestamp(row.reply_id) : null,
        result: replyResult(reply)
      }
    })

  const runRow = (rows: ReadonlyArray<MessageRow>) => rows.find((row) => row.tag === "run")

  const loadTree = Effect.fnUntraced(function*(
    start: ExecutionRef,
    controllable: (workflowName: string) => boolean
  ) {
    // Walk up to the root. The guard stops at a cycle or a missing parent.
    let root = start
    const seen = new Set<string>()
    while (!seen.has(`${root.workflowName}/${root.executionId}`) && seen.size < 64) {
      seen.add(`${root.workflowName}/${root.executionId}`)
      const run = runRow(yield* entityMessages(workflowPrefix + root.workflowName, root.executionId))
      const parent = run ? parentOf(parseJson(run.payload)) : null
      if (parent === null) break
      root = parent
    }

    const nodes: Array<TreeNode> = []
    const visited = new Set<string>()
    const visit: (ref: ExecutionRef, depth: number) => Effect.Effect<void, SqlError.SqlError> = Effect.fnUntraced(
      function*(ref, depth) {
        const key = `${ref.workflowName}/${ref.executionId}`
        if (visited.has(key) || nodes.length >= 500) return
        visited.add(key)
        const rows = yield* entityMessages(workflowPrefix + ref.workflowName, ref.executionId)
        const run = runRow(rows)
        if (!run) return
        const execution = toExecution(run, [], controllable)
        nodes.push({
          workflowName: execution.workflowName,
          executionId: execution.executionId,
          status: execution.status,
          startedAt: execution.startedAt,
          endedAt: execution.endedAt,
          parent: execution.parent,
          depth,
          activities: toActivities(rows, isTerminal(execution.status))
        })
        for (const child of yield* childRuns(ref)) {
          yield* visit({ workflowName: workflowName(child.entity_type), executionId: child.entity_id }, depth + 1)
        }
      }
    )
    yield* visit(root, 0)
    return nodes
  })

  const execution: WorkflowStorage["Service"]["execution"] = Effect.fn("WorkflowStorage.execution")(
    function*(ref, { controllable }) {
      const rows = yield* entityMessages(workflowPrefix + ref.workflowName, ref.executionId)
      const run = runRow(rows)
      if (!run) return Option.none()

      const reply = parseJson(run.reply_payload)
      const status = runStatus(reply)
      const terminal = isTerminal(status)
      const activities = toActivities(rows, terminal)
      const children = yield* childRuns(ref)
      const clockRows = (yield* entityMessages(clockEntityType, ref.executionId)).filter((row) =>
        get(parseJson(row.payload), "workflowName") === ref.workflowName
      )

      const timeline: Array<TimelineEvent> = [{
        at: timestamp(run.id),
        kind: "Started",
        label: "Workflow started",
        detail: null
      }]
      for (const activity of activities) {
        const attempt = activity.attempt > 1 ? ` (attempt ${activity.attempt})` : ""
        timeline.push({
          at: activity.startedAt,
          kind: "ActivityStarted",
          label: `${activity.name}${attempt} started`,
          detail: null
        })
        if (activity.endedAt !== null && (activity.status === "Succeeded" || activity.status === "Failed")) {
          timeline.push({
            at: activity.endedAt,
            kind: activity.status === "Succeeded" ? "ActivityCompleted" : "ActivityFailed",
            label: `${activity.name}${attempt} ${activity.status === "Succeeded" ? "completed" : "failed"}`,
            detail: activity.status === "Failed" ? JSON.stringify(activity.result) : null
          })
        }
      }
      const deferreds: Array<ExecutionDetail["deferreds"][number]> = []
      for (const row of rows) {
        const payload = parseJson(row.payload)
        if (row.tag === "deferred") {
          const name = String(get(payload, "name") ?? "")
          const at = timestamp(row.id)
          if (name === interruptSignal) {
            timeline.push({ at, kind: "InterruptRequested", label: "Interrupt requested", detail: null })
          } else if (name.startsWith("DurableClock/")) {
            timeline.push({ at, kind: "ClockFired", label: `${name.slice(13)} clock fired`, detail: null })
          } else {
            deferreds.push({ name, at, exit: (get(payload, "exit") ?? null) as Schema.Json })
            timeline.push({ at, kind: "DeferredCompleted", label: `${name} completed`, detail: null })
          }
        } else if (row.tag === "resume" && Predicate.isString(get(payload, "childWorkflowName"))) {
          timeline.push({
            at: timestamp(row.id),
            kind: "ChildCompleted",
            label: `Child ${get(payload, "childWorkflowName")} finished`,
            detail: String(get(payload, "childExecutionId") ?? "")
          })
        }
      }
      for (const child of children) {
        timeline.push({
          at: timestamp(child.id),
          kind: "ChildStarted",
          label: `Child ${workflowName(child.entity_type)} started`,
          detail: child.entity_id
        })
      }
      const clocks = clockRows.map((row) => {
        const payload = parseJson(row.payload)
        const wakeUp = Number(get(payload, "wakeUp") ?? row.deliver_at ?? 0)
        timeline.push({
          at: timestamp(row.id),
          kind: "ClockScheduled",
          label: `${get(payload, "name")} clock scheduled`,
          detail: `wakes at ${new Date(wakeUp).toISOString()}`
        })
        return { name: String(get(payload, "name") ?? ""), wakeUp, fired: row.reply_id !== null }
      })
      if (run.reply_id !== null) {
        const at = timestamp(run.reply_id)
        if (status === "Succeeded") {
          timeline.push({ at, kind: "Completed", label: "Workflow completed", detail: null })
        } else if (status === "Failed") {
          timeline.push({ at, kind: "Failed", label: "Workflow failed", detail: JSON.stringify(replyResult(reply)) })
        } else if (status === "Interrupted") {
          timeline.push({ at, kind: "Interrupted", label: "Workflow interrupted", detail: null })
        } else {
          timeline.push({ at, kind: "Suspended", label: "Workflow suspended", detail: null })
        }
      }
      timeline.sort((a, b) => a.at - b.at)

      const detail: ExecutionDetail = {
        execution: toExecution(
          run,
          activities.filter((activity) => activity.status === "Running").map((activity) => activity.name),
          controllable
        ),
        payload: withoutParent(parseJson(run.payload)),
        result: replyResult(reply),
        activities,
        clocks,
        deferreds,
        timeline,
        tree: yield* loadTree(ref, controllable)
      }
      return Option.some(detail)
    }
  )

  const seenWorkflows: WorkflowStorage["Service"]["seenWorkflows"] = Effect.gen(function*() {
    const byType = new Map<string, { counts: Record<ExecutionStatus, number>; total: number; lastId: string }>()
    for (const row of yield* statusCounts) {
      const entry = byType.get(row.entity_type) ?? { counts: emptyCounts(), total: 0, lastId: row.last_id }
      entry.counts[row.status] += Number(row.n)
      entry.total += Number(row.n)
      if (BigInt(row.last_id) > BigInt(entry.lastId)) entry.lastId = row.last_id
      byType.set(row.entity_type, entry)
    }

    const activityNames = new Map<string, Set<string>>()
    const activityRows = yield* sql<{ entity_type: string; payload: string | null }>`
      SELECT DISTINCT m.entity_type, m.payload FROM ${messages} m
      WHERE m.kind = ${requestKind} AND m.tag = 'activity'
    `
    for (const row of activityRows) {
      const name = get(parseJson(row.payload), "name")
      if (!Predicate.isString(name)) continue
      const names = activityNames.get(row.entity_type) ?? new Set()
      names.add(name)
      activityNames.set(row.entity_type, names)
    }

    const lastIds = Array.from(byType.values(), (entry) => entry.lastId)
    const lastPayloads = new Map<string, Schema.Json>()
    if (lastIds.length > 0) {
      const rows = yield* sql<{ entity_type: string; payload: string | null }>`
        SELECT m.entity_type, m.payload FROM ${messages} m
        WHERE m.id IN (${sql.literal(lastIds.map((id) => BigInt(id).toString()).join(","))})
      `
      for (const row of rows) lastPayloads.set(row.entity_type, withoutParent(parseJson(row.payload)))
    }

    return Array.from(byType, ([entityType, entry]): SeenWorkflow => ({
      name: workflowName(entityType),
      counts: entry.counts,
      total: entry.total,
      lastStartedAt: timestamp(entry.lastId),
      lastPayload: lastPayloads.get(entityType) ?? null,
      activityNames: Array.from(activityNames.get(entityType) ?? []).sort()
    }))
  }).pipe(Effect.withSpan("WorkflowStorage.seenWorkflows"))

  const runners: WorkflowStorage["Service"]["runners"] = Effect.gen(function*() {
    // In-memory runner storage has no tables; that is "no runners", not a failure.
    const runnerRows = yield* sql<{
      machine_id: number
      address: string
      runner: string
      healthy: number | boolean
      last_heartbeat: unknown
    }>`SELECT machine_id, address, runner, healthy, last_heartbeat FROM ${runnersTable} ORDER BY machine_id`.pipe(
      Effect.orElseSucceed(() => [])
    )
    const lockRows = yield* sql<{ address: string; n: number | string }>`
      SELECT address, COUNT(*) AS n FROM ${locks} GROUP BY address
    `.pipe(Effect.orElseSucceed(() => []))
    const shards = new Map(lockRows.map((row) => [row.address, Number(row.n)]))
    const pending = yield* sql<{ n: number | string }>`
      SELECT COUNT(*) AS n FROM ${messages} m WHERE m.processed = FALSE AND m.kind = ${requestKind}
    `
    return {
      runners: runnerRows.map((row) => {
        const runner = parseJson(row.runner)
        const groups = get(runner, "groups")
        return {
          address: row.address,
          machineId: Number(row.machine_id),
          groups: Array.isArray(groups) ? groups.filter(Predicate.isString) : [],
          weight: Number(get(runner, "weight") ?? 1),
          healthy: Boolean(row.healthy),
          lastHeartbeat: toDateMillis(row.last_heartbeat),
          shards: shards.get(row.address) ?? 0
        }
      }),
      totalShards: lockRows.reduce((sum, row) => sum + Number(row.n), 0),
      unprocessedMessages: Number(pending[0]?.n ?? 0)
    }
  }).pipe(Effect.withSpan("WorkflowStorage.runners"))

  return WorkflowStorage.of({ overview, execution, seenWorkflows, runners })
})
