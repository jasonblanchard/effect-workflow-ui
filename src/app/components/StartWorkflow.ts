/**
 * A button that opens a dialog to start a workflow: pick a registered
 * workflow, edit its JSON payload and submit. The server decodes the payload
 * with the workflow's schema, so a wrong shape comes back as an error here.
 */
import { Option, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Dialog, DialogDismissReason } from "effect/ui/kit"
import { Button, type ButtonSize, type ButtonVariant } from "#ui/button"
import {
  DialogBackdrop,
  DialogBody,
  DialogCloseIcon,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogViewport
} from "#ui/dialog"
import { inputVariants } from "#ui/input"
import { Textarea } from "#ui/textarea"
import { ExecutionRef, WorkflowDefinition } from "../../api/Domain.ts"
import { StartWorkflow as StartWorkflowCommand } from "../client.ts"
import { json } from "../format.ts"
import { errorMessage } from "./views.ts"

export const StartWorkflowMessage = UiSchema.TaggedEnum({
  RequestedOpenDialog: {},
  RequestedCloseDialog: { reason: DialogDismissReason },
  SelectedWorkflow: { name: Schema.String },
  UpdatedPayload: { text: Schema.String },
  SubmittedStartForm: {},
  SucceededStartWorkflow: { execution: ExecutionRef },
  FailedStartWorkflow: { reason: Schema.String }
})

export const StartWorkflowEvents = UiSchema.TaggedEnum({
  Started: { execution: ExecutionRef }
})

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

const templateFor = (workflows: ReadonlyArray<WorkflowDefinition>, name: string): string => {
  const workflow = workflows.find((workflow) => workflow.name === name)
  return json(workflow?.payloadTemplate ?? {})
}

export const StartWorkflow = Html.component({
  name: "StartWorkflow",
  props: Schema.Struct({
    // Only registered workflows can be started.
    workflows: Schema.Array(WorkflowDefinition),
    // The workflow selected when the dialog opens. Defaults to the first.
    workflowName: Schema.optional(Schema.String),
    label: Schema.String,
    variant: Schema.optional(Schema.Literals(["default", "outline", "secondary", "ghost"])),
    size: Schema.optional(Schema.Literals(["default", "sm"]))
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    workflowName: Schema.String,
    payload: Schema.String,
    error: Schema.NullOr(Schema.String)
  }),
  message: StartWorkflowMessage,
  events: StartWorkflowEvents
}).make({
  init: () => ({ open: false, workflowName: "", payload: "{}", error: null }),
  update: {
    RequestedOpenDialog: ($) => {
      const name = $.props.workflowName ?? $.props.workflows[0]?.name ?? ""
      return $.evolve({ open: true, workflowName: name, payload: templateFor($.props.workflows, name), error: null })
    },
    RequestedCloseDialog: ($) => $.evolve({ open: false }),
    SelectedWorkflow: ($, { name }) =>
      $.evolve({ workflowName: name, payload: templateFor($.props.workflows, name), error: null }),
    UpdatedPayload: ($, { text }) => $.evolve({ payload: text, error: null }),
    SubmittedStartForm: ($) => {
      const payload = parseJson($.model.payload)
      if (Option.isNone(payload)) return $.evolve({ error: "The payload isn't valid JSON." })
      return $.evolve({ error: null }).run(
        StartWorkflowCommand.make({ workflowName: $.model.workflowName, payload: payload.value }).pipe(
          Command.match({
            onSuccess: (execution) => StartWorkflowMessage.SucceededStartWorkflow({ execution }),
            onFailure: (error) => StartWorkflowMessage.FailedStartWorkflow({ reason: errorMessage(error) })
          })
        )
      )
    },
    SucceededStartWorkflow: ($, { execution }) =>
      $.evolve({ open: false }).emit(StartWorkflowEvents.Started({ execution })),
    FailedStartWorkflow: ($, { reason }) => $.evolve({ error: reason })
  },
  view: (h, model) => {
    const selected = h.props.workflows.find((workflow) => workflow.name === model.workflowName)
    const starting = h.isRunning(StartWorkflowCommand)
    return Dialog(h, {
      props: { open: model.open },
      onEmit: {
        RequestedOpen: () => StartWorkflowMessage.RequestedOpenDialog(),
        RequestedClose: ({ reason }) => StartWorkflowMessage.RequestedCloseDialog({ reason }),
        Settled: () => undefined
      },
      view: (dialog) =>
        h.div.style({ display: "contents" }).children(
          Button(h, {
            element: dialog.trigger(h.button),
            variant: (h.props.variant ?? "default") satisfies ButtonVariant,
            size: (h.props.size ?? "default") satisfies ButtonSize,
            props: { disabled: h.props.workflows.length === 0 }
          }).children(h.props.label),
          dialog.portal(h.div)?.children(
            DialogBackdrop(h, dialog),
            DialogViewport(h, dialog).children(
              DialogPopup(h, dialog, { size: "lg" }).children(
                DialogHeader(h).children(
                  DialogTitle(h, dialog).children("Start a workflow"),
                  DialogDescription(h, dialog).children(
                    "The payload is decoded with the workflow's schema. Its idempotency key decides the execution id, " +
                      "so starting the same payload twice returns the existing execution."
                  )
                ),
                h.form.class("contents").on("submit", StartWorkflowMessage.SubmittedStartForm()).children(
                  DialogBody(h).children(
                    h.label.class("flex flex-col gap-1.5").children(
                      h.span.class("text-xs font-medium").children("Workflow"),
                      h.select.class(inputVariants()).value(model.workflowName)
                        .on("change", ({ value }) => StartWorkflowMessage.SelectedWorkflow({ name: value }))
                        .children(
                          h.props.workflows.map((workflow) =>
                            h.option.key(workflow.name).attr("value", workflow.name).children(workflow.name)
                          )
                        )
                    ),
                    h.label.class("flex flex-col gap-1.5").children(
                      h.span.class("text-xs font-medium").children("Payload (JSON)"),
                      Textarea(h, { class: "min-h-48 font-mono text-xs" })
                        .attrs({ spellcheck: "false", "aria-invalid": model.error === null ? undefined : "true" })
                        .value(model.payload)
                        .on("input", ({ value }) => StartWorkflowMessage.UpdatedPayload({ text: value }))
                    ),
                    selected?.payloadSchema != null && h.details.class("text-xs text-muted-foreground").children(
                      h.summary.class("cursor-pointer select-none").children("Payload schema"),
                      h.pre.class("mt-2 max-h-48 overflow-auto rounded-md border bg-muted/50 p-3 font-mono").children(
                        json(selected.payloadSchema)
                      )
                    ),
                    model.error !== null &&
                      h.p.attr("role", "alert").class(
                        "m-0 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 font-mono text-xs " +
                          "whitespace-pre-wrap text-destructive"
                      ).children(model.error)
                  ),
                  DialogFooter(h).children(
                    Button(h, { element: dialog.close(h.button), variant: "outline", props: { type: "button" } })
                      .children("Cancel"),
                    Button(h, { loading: starting, props: { type: "submit" } }).children(
                      starting ? "Starting" : "Start workflow"
                    )
                  )
                ),
                DialogCloseIcon(h, dialog)
              )
            )
          )
        )
    })
  }
})
