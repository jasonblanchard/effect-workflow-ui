/**
 * Every workflow the server knows: the ones registered with it, with their
 * payload, success and error schemas, and the ones only seen in storage.
 */
import { Predicate, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Head, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Badge } from "#ui/badge"
import { buttonVariants } from "#ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "#ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "#ui/empty"
import { ExecutionRef, ExecutionStatus, type WorkflowDefinition } from "../../api/Domain.ts"
import { WatchWorkflows } from "../client.ts"
import { StartWorkflow } from "../components/StartWorkflow.ts"
import { causeMessage, ErrorState, JsonBlock, Loading, Mono, PageHeader, statusLabel } from "../components/views.ts"
import { ago } from "../format.ts"
import { AppRoute } from "../routes.ts"

const Navigation = Router.navigable(AppRoute)

export const WorkflowsPageMessage = UiSchema.TaggedEnum({
  StartedWorkflow: { execution: ExecutionRef }
})

interface Field {
  readonly name: string
  readonly type: string
  readonly required: boolean
}

/** A short type name for a JSON Schema node. */
const typeName = (schema: unknown, definitions: Record<string, unknown>): string => {
  if (!Predicate.isObject(schema)) return "unknown"
  const node = schema as Record<string, unknown>
  if (Predicate.isString(node.$ref)) return node.$ref.slice(node.$ref.lastIndexOf("/") + 1).replace(/Encoded$/, "")
  if (Array.isArray(node.enum)) return node.enum.map((value) => JSON.stringify(value)).join(" | ")
  if ("const" in node) return JSON.stringify(node.const)
  for (const key of ["anyOf", "oneOf"]) {
    const members = node[key]
    if (Array.isArray(members)) return members.map((member) => typeName(member, definitions)).join(" | ")
  }
  if (node.type === "array") return `${typeName(node.items, definitions)}[]`
  if (Predicate.isString(node.type)) return node.type
  return "unknown"
}

/** The top-level fields of an object schema, following a root `$ref`. */
const fieldsOf = (schema: Schema.Json): ReadonlyArray<Field> | null => {
  if (!Predicate.isObject(schema)) return null
  const root = schema as Record<string, unknown>
  const definitions = (Predicate.isObject(root.$defs) ? root.$defs : {}) as Record<string, unknown>
  const node = Predicate.isString(root.$ref)
    ? definitions[root.$ref.slice(root.$ref.lastIndexOf("/") + 1)] as Record<string, unknown> | undefined
    : root
  if (node === undefined || !Predicate.isObject(node.properties)) return null
  const required = Array.isArray(node.required) ? node.required : []
  return Object.entries(node.properties as Record<string, unknown>).map(([name, property]) => ({
    name,
    type: typeName(property, definitions),
    required: required.includes(name)
  }))
}

export const WorkflowsPage = Html.component({
  name: "WorkflowsPage",
  props: Schema.Struct({ now: Schema.Number }),
  model: Schema.Struct({}),
  message: WorkflowsPageMessage,
  queries: { workflows: { query: WatchWorkflows, args: () => ({}) } }
}).make({
  init: () => ({}),
  update: {
    StartedWorkflow: ($, { execution }) =>
      $.run(Navigation.Execution.push({ params: execution }).pipe(Command.asNoop))
  },
  head: () => [Head.title("Workflows")],
  view: (h) => {
    const now = h.props.now

    const schema = (title: string, value: Schema.Json) => {
      const fields = fieldsOf(value)
      return h.section.class("flex min-w-0 flex-col gap-2").children(
        h.h4.class("m-0 text-xs font-medium text-muted-foreground").children(title),
        value === null
          ? h.p.class("m-0 text-[13px] text-muted-foreground").children("No schema")
          : fields === null
          ? Mono(h).children(typeName(value, {}) === "unknown" ? "void" : typeName(value, {}))
          : fields.length === 0
          ? h.p.class("m-0 text-[13px] text-muted-foreground").children("No fields")
          : h.ul.class("m-0 flex list-none flex-col gap-1 p-0").children(fields.map((field) =>
            h.li.key(field.name).class("flex items-baseline gap-2 text-[13px]").children(
              Mono(h, { class: "font-medium" }).children(field.name, field.required ? "" : "?"),
              Mono(h, { class: "min-w-0 break-words text-muted-foreground" }).children(field.type)
            )
          )),
        value !== null && h.details.class("text-xs text-muted-foreground").children(
          h.summary.class("cursor-pointer select-none").children("JSON Schema"),
          JsonBlock(h, value, { class: "mt-2" })
        )
      )
    }

    const card = (workflow: WorkflowDefinition, registered: ReadonlyArray<WorkflowDefinition>) =>
      Card(h).key(workflow.name).children(
        CardHeader(h).children(
          CardTitle(h, { class: "flex items-center gap-2" }).children(
            workflow.name,
            workflow.registered
              ? Badge(h, { variant: "success" }).children("Registered")
              : Badge(h, { variant: "outline" }).children("Seen in storage")
          ),
          CardDescription(h).children(
            `${workflow.total.toLocaleString()} execution${workflow.total === 1 ? "" : "s"}`,
            workflow.lastStartedAt !== null && now !== 0 ? ` · last started ${ago(workflow.lastStartedAt, now)}` : ""
          ),
          CardAction(h).children(
            h.a
              .attr("href", AppRoute.Executions.href({ search: { workflow: workflow.name } }))
              .class(buttonVariants({ variant: "outline", size: "sm" }))
              .children("Executions"),
            workflow.registered && StartWorkflow(h, {
              key: workflow.name,
              props: { workflows: registered, workflowName: workflow.name, label: "Start", size: "sm" },
              onEmit: { Started: ({ execution }) => WorkflowsPageMessage.StartedWorkflow({ execution }) }
            })
          )
        ),
        CardContent(h, { class: "flex flex-col gap-5" }).children(
          h.div.class("flex flex-wrap gap-1.5").children(
            ExecutionStatus.literals.filter((status) => workflow.counts[status] > 0).map((status) =>
              h.a
                .key(status)
                .attr("href", AppRoute.Executions.href({ search: { workflow: workflow.name, status } }))
                .class("rounded-full border px-2 py-0.5 text-xs text-muted-foreground no-underline hover:bg-accent")
                .children(`${statusLabel(status)} ${workflow.counts[status].toLocaleString()}`)
            )
          ),
          workflow.registered
            ? h.div.class("grid gap-5 md:grid-cols-3").children(
              schema("Payload", workflow.payloadSchema),
              schema("Success", workflow.successSchema),
              schema("Error", workflow.errorSchema)
            )
            : h.div.class("flex flex-col gap-2").children(
              h.p.class("m-0 text-[13px] text-muted-foreground").children(
                "This workflow isn't registered with the UI server, so its schemas aren't known. " +
                  "Pass it to WorkflowUi.layer to see them and to start it from here."
              ),
              workflow.lastPayload !== null && h.div.class("flex flex-col gap-2").children(
                h.h4.class("m-0 text-xs font-medium text-muted-foreground").children("Most recent payload"),
                JsonBlock(h, workflow.lastPayload)
              )
            ),
          workflow.activityNames.length > 0 && h.div.class("flex flex-col gap-2").children(
            h.h4.class("m-0 text-xs font-medium text-muted-foreground").children("Activities seen"),
            h.div.class("flex flex-wrap gap-1.5").children(
              workflow.activityNames.map((name) =>
                Badge(h, { variant: "secondary", size: "lg" }).key(name).children(name)
              )
            )
          )
        )
      )

    return h.div.class("flex flex-col gap-6").children(
      PageHeader(h, {
        title: "Workflows",
        description: "Workflow definitions registered with this server or seen in storage, and their schemas."
      }),
      AsyncResult.match(h.queries.workflows, {
        onInitial: () => Loading(h, "Loading workflows"),
        onFailure: ({ cause }) => ErrorState(h, { title: "Couldn't load workflows", description: causeMessage(cause) }),
        onSuccess: ({ value }) => {
          const registered = value.filter((workflow) => workflow.registered)
          return value.length === 0
            ? Empty(h, { variant: "outline" }).children(
              EmptyHeader(h).children(
                EmptyTitle(h).children("No workflows"),
                EmptyDescription(h).children(
                  "Pass workflows to WorkflowUi.layer, or run one so it shows up in storage."
                )
              )
            )
            : h.div.class("flex flex-col gap-4").children(value.map((workflow) => card(workflow, registered)))
        }
      })
    )
  }
})
