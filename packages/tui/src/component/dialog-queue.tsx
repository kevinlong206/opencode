import { TextareaRenderable } from "@opentui/core"
import { useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createSignal, Match, onCleanup, onMount, Switch } from "solid-js"
import type { SessionInbox } from "@opencode/schema/session-inbox"
import { SessionMessage } from "@opencode/schema/session-message"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { useCursorStyle } from "../config"
import type { ProjectedPrompt } from "../prompt/codec"
import { DIALOG_LIST_INSET, DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { errorMessage } from "../util/error"

export type QueuedPrompt = {
  id: string
  text: string
  payload: ProjectedPrompt
  revision?: string
}

type Draft = { prompts: QueuedPrompt[]; text: string; files: number[] }

export function DialogQueueEmpty() {
  const theme = useTheme().surface("dialog")
  const queueKey = Keymap.useShortcut("prompt.queue")
  return (
    <DialogLayout header={<DialogHeader title="Queued prompts" />}>
      <text fg={theme.text.muted} wrapMode="word">
        No queued prompts yet. Use {queueKey() ?? "the Queue prompt shortcut"} while OpenCode is working to queue a
        prompt, then return here to manage it.
      </text>
    </DialogLayout>
  )
}

/** All editing is local until an explicit save. The host checks revisions against delivery in one transaction. */
export function DialogQueue(props: {
  prompts: readonly QueuedPrompt[]
  onMutate: (edit: SessionInbox.QueueEdit) => Promise<void>
  onRefresh?: () => void
  onUndo?: (id: string) => void
  onSteer?: (id: string) => void
  loading?: boolean
  loadError?: string
  steering?: number
}) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const queueKey = Keymap.useShortcut("prompt.queue")
  const [mode, setMode] = createSignal<"list" | "editor" | "attachments" | "delete">("list")
  const [draft, setDraft] = createSignal<Draft>({ prompts: [], text: "", files: [] })
  const [marked, setMarked] = createSignal<string[]>([])
  const [focused, setFocused] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  const files = createMemo(() => draft().prompts.flatMap((prompt) => prompt.payload.files ?? []))
  const back = () => {
    setError("")
    setMode("list")
  }
  const select = (prompts: QueuedPrompt[]) => {
    if (!sources(prompts)) return
    setError("")
    setDraft({
      prompts,
      text: prompts.map((prompt) => prompt.text).join("\n\n"),
      files: prompts.flatMap((prompt) => prompt.payload.files ?? []).map((_, index) => index),
    })
    setMode("editor")
  }
  const sources = (prompts: QueuedPrompt[]) => {
    if (prompts.some((prompt) => !prompt.revision)) {
      props.onRefresh?.()
      setError("The queue is refreshing. Try again once it has loaded.")
      return
    }
    return prompts.map((prompt) => ({ id: SessionMessage.ID.make(prompt.id), revision: prompt.revision ?? "" }))
  }
  const mutate = (edit: SessionInbox.QueueEdit) => {
    if (busy()) return
    setBusy(true)
    setError("")
    void props
      .onMutate(edit)
      .then(
        () => {
          setMarked([])
          setMode("list")
        },
        (error) => setError(errorMessage(error)),
      )
      .finally(() => setBusy(false))
  }
  const move = (id: string, type: "up" | "down") => {
    const prompt = props.prompts.find((prompt) => prompt.id === id)
    if (!prompt) return
    const refs = sources([prompt])
    if (refs) mutate({ type, sources: refs })
  }
  const save = () => {
    const refs = sources(draft().prompts)
    if (!refs) return
    if (draft().prompts.length > 1) return mutate({ type: "merge", sources: refs, text: draft().text })
    mutate({ type: "edit", sources: refs, text: draft().text, files: draft().files })
  }
  const merge = () => {
    const selected = props.prompts.filter((prompt) => marked().includes(prompt.id))
    if (selected.length < 2) return setError("Mark at least two adjacent prompts with Space, then consolidate.")
    const start = props.prompts.indexOf(selected[0])
    if (selected.some((prompt, index) => props.prompts[start + index]?.id !== prompt.id))
      return setError("Select adjacent prompts to preserve the order of queued work.")
    select(selected)
  }
  const message = () =>
    error() ? (
      <text fg={theme.text.feedback.error.base} wrapMode="word">
        {error()}
      </text>
    ) : undefined

  onMount(() => dialog.setSize("large"))

  return (
    <Switch>
      <Match when={mode() === "list"}>
        <DialogSelect
          title="Queued prompts"
          description="Changes save immediately. Active work and queue delivery continue."
          skipFilter
          renderFilter={false}
          preserveSelection
          current={focused()}
          locked={busy()}
          options={props.prompts.map((prompt, index) => ({
            value: prompt.id,
            title: `${marked().includes(prompt.id) ? "[x]" : "[ ]"} ${index + 1}. ${prompt.text.replaceAll("\n", " ") || "(attachment)"}`,
            footer: prompt.payload.files?.length ? `${prompt.payload.files.length} files` : undefined,
            detail: () => (
              <text fg={theme.text.muted} maxHeight={5} wrapMode="word">
                {prompt.text}
              </text>
            ),
          }))}
          onMove={(option) => setFocused(option.value)}
          onSelect={(option) => {
            const prompt = props.prompts.find((prompt) => prompt.id === option.value)
            if (prompt) select([prompt])
          }}
          onCancel={() => {
            if (!busy()) dialog.clear()
          }}
          emptyView={
            <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET} gap={1}>
              <text fg={props.loadError ? theme.text.feedback.error.base : theme.text.muted} wrapMode="word">
                {props.loading
                  ? "Loading queued prompts…"
                  : props.loadError
                    ? `Unable to load the queue: ${props.loadError}`
                    : props.steering
                      ? `No queued prompts. ${props.steering} pending steering message(s) will join the active work.`
                      : "No queued prompts are pending. Prompts already delivered to the agent are in the conversation history."}
              </text>
              <text fg={theme.text.muted} wrapMode="word">
                Enter steers instead. Use {queueKey() ?? "the Queue prompt shortcut"} to queue a prompt while OpenCode
                is working. Queue delivery continues while this manager is open.
              </text>
            </box>
          }
          footer={message()}
          footerWrap
          footerHints={props.prompts.length ? [{ title: "edit", label: "enter", group: "primary" }] : []}
          actions={
            props.prompts.length
              ? [
                  {
                    command: "queued_prompt.mark",
                    title: "mark",
                    group: "secondary",
                    onTrigger: (option) =>
                      setMarked((ids) =>
                        ids.includes(option.value) ? ids.filter((id) => id !== option.value) : [...ids, option.value],
                      ),
                  },
                  {
                    command: "queued_prompt.up",
                    title: "move up",
                    group: "secondary",
                    onTrigger: (option) => move(option.value, "up"),
                  },
                  {
                    command: "queued_prompt.down",
                    title: "move down",
                    group: "secondary",
                    onTrigger: (option) => move(option.value, "down"),
                  },
                  {
                    command: "queued_prompt.delete",
                    title: "delete",
                    group: "secondary",
                    onTrigger: (option) => {
                      const prompt = props.prompts.find((prompt) => prompt.id === option.value)
                      if (!prompt) return
                      setDraft({ prompts: [prompt], text: prompt.text, files: [] })
                      setError("")
                      setMode("delete")
                    },
                  },
                  { command: "queued_prompt.merge", title: "consolidate", selection: "none", onTrigger: merge },
                  ...(props.onUndo
                    ? [
                        {
                          command: "queued_prompt.undo",
                          title: "to composer",
                          group: "secondary" as const,
                          onTrigger: (option: { value: string }) => props.onUndo?.(option.value),
                        },
                      ]
                    : []),
                  ...(props.onSteer
                    ? [
                        {
                          command: "queued_prompt.steer",
                          title: "steer",
                          group: "secondary" as const,
                          onTrigger: (option: { value: string }) => props.onSteer?.(option.value),
                        },
                      ]
                    : []),
                ]
              : []
          }
        />
      </Match>
      <Match when={mode() === "delete"}>
        <DialogSelect
          title="Delete queued prompt?"
          description={draft().text.length > 160 ? `${draft().text.slice(0, 160)}…` : draft().text}
          skipFilter
          renderFilter={false}
          locked={busy()}
          options={[
            { title: "Cancel", value: false },
            { title: "Delete prompt and its attachments", value: true },
          ]}
          footer={message()}
          onCancel={back}
          onSelect={(option) => {
            if (!option.value) return back()
            const refs = sources(draft().prompts)
            if (refs) mutate({ type: "delete", sources: refs })
          }}
        />
      </Match>
      <Match when={mode() === "attachments"}>
        <DialogSelect
          title="Keep attachments"
          description="Enter or Space toggles an attachment. Escape returns to the prompt. Nothing changes until Save."
          skipFilter
          renderFilter={false}
          preserveSelection
          options={files().map((file, index) => ({
            title: `${draft().files.includes(index) ? "[x]" : "[ ]"} ${file.name ?? file.description ?? file.mime}`,
            value: index,
          }))}
          onSelect={(option) =>
            setDraft((draft) => ({
              ...draft,
              files: draft.files.includes(option.value)
                ? draft.files.filter((index) => index !== option.value)
                : [...draft.files, option.value].sort((a, b) => a - b),
            }))
          }
          actions={[
            {
              command: "queued_prompt.mark",
              title: "toggle",
              onTrigger: (option) =>
                setDraft((draft) => ({
                  ...draft,
                  files: draft.files.includes(option.value)
                    ? draft.files.filter((index) => index !== option.value)
                    : [...draft.files, option.value].sort((a, b) => a - b),
                })),
            },
          ]}
          onCancel={() => setMode("editor")}
        />
      </Match>
      <Match when={mode() === "editor"}>
        <QueuePromptEditor
          title={draft().prompts.length > 1 ? `Consolidate ${draft().prompts.length} prompts` : "Edit queued prompt"}
          text={draft().text}
          attachments={draft().files.length}
          canEditAttachments={draft().prompts.length === 1 && files().length > 0}
          busy={busy()}
          error={error()}
          onChange={(text) => setDraft((draft) => ({ ...draft, text }))}
          onAttachments={() => setMode("attachments")}
          onSave={save}
          onCancel={back}
        />
      </Match>
    </Switch>
  )
}

function QueuePromptEditor(props: {
  title: string
  text: string
  attachments: number
  canEditAttachments: boolean
  busy: boolean
  error: string
  onChange: (text: string) => void
  onSave: () => void
  onCancel: () => void
  onAttachments: () => void
}) {
  const theme = useTheme().surface("dialog")
  const dimensions = useTerminalDimensions()
  const cursorStyle = useCursorStyle()
  const renderer = useRenderer()
  const keymap = Keymap.use()
  const [target, setTarget] = createSignal<TextareaRenderable>()
  const [mode, setMode] = createSignal<"insert" | "normal">("insert")
  const [command, setCommand] = createSignal<string>()
  const [pending, setPending] = createSignal("")
  const [notice, setNotice] = createSignal("")
  const save = () => {
    const textarea = target()
    if (textarea) props.onChange(textarea.plainText)
    props.onSave()
  }
  const normalCursor = (textarea: TextareaRenderable) => {
    if (textarea.logicalCursor.col > 0 && textarea.logicalCursor.col === textarea.editBuffer.getEOL().col)
      textarea.moveCursorLeft()
  }

  // Own Enter/Escape and NORMAL-mode text before the shared managed-input layer sees them. The interceptor
  // is scoped to this focused textarea: it cannot edit the composer or leak Vim bindings into other dialogs.
  onCleanup(
    keymap.intercept(
      "key",
      ({ event, consume }) => {
        const textarea = target()
        if (!textarea || renderer.currentFocusedEditor !== textarea) return
        if (props.busy) return consume()
        const modified = event.ctrl || event.meta || event.option || event.super || event.hyper
        if (event.name === "escape" || (event.ctrl && event.name === "c")) {
          consume()
          if (mode() === "insert" && textarea.logicalCursor.col > 0) textarea.moveCursorLeft()
          setMode("normal")
          setCommand(undefined)
          setPending("")
          setNotice("")
          return
        }
        if (mode() === "insert") {
          if (event.name !== "return" || modified) return
          consume()
          textarea.newLine()
          return
        }
        if (event.ctrl && event.name === "r") {
          consume()
          textarea.redo()
          normalCursor(textarea)
          return
        }
        if (modified) return
        consume()
        if (command() !== undefined) {
          if (event.name === "return") {
            const text = command()?.trim()
            setCommand(undefined)
            if (text === "wq" || text === "x") return save()
            if (text === "q!") return props.onCancel()
            setNotice(`Unsupported command :${text}. Use :wq to save or :q! to discard.`)
            return
          }
          if (event.name === "backspace") return setCommand((text) => text?.slice(0, -1))
          if (/^[^\p{C}\p{Zl}\p{Zp}]+$/u.test(event.sequence)) setCommand((text) => (text ?? "") + event.sequence)
          return
        }
        const key = event.sequence.length === 1 && !/\p{C}/u.test(event.sequence) ? event.sequence : event.name
        const sequence = pending() + key
        setPending("")
        setNotice("")
        if (sequence === "gg") {
          textarea.gotoBufferHome()
          return
        }
        if (sequence === "dd") {
          textarea.deleteLine()
          normalCursor(textarea)
          return
        }
        if (key === "g" || key === "d") return setPending(key)
        if (key === ":") return setCommand("")
        if (key === "i") return setMode("insert")
        if (key === "a") {
          if (textarea.logicalCursor.col < textarea.editBuffer.getEOL().col) textarea.moveCursorRight()
          setMode("insert")
          return
        }
        if (key === "A") {
          textarea.gotoLineEnd()
          setMode("insert")
          return
        }
        if (key === "I") {
          const line = textarea.plainText.split("\n")[textarea.logicalCursor.row] ?? ""
          textarea.setCursor(
            textarea.logicalCursor.row,
            textarea.editBuffer.measureText(line.match(/^\s*/u)?.[0] ?? ""),
          )
          setMode("insert")
          return
        }
        if (key === "o") {
          textarea.gotoLineEnd()
          textarea.newLine()
          setMode("insert")
          return
        }
        if (key === "O") {
          textarea.gotoLineStart()
          textarea.newLine()
          textarea.moveCursorUp()
          setMode("insert")
          return
        }
        if (key === "h" || key === "left") {
          if (textarea.logicalCursor.col > 0) textarea.moveCursorLeft()
          return
        }
        if (key === "l" || key === "right") {
          if (textarea.logicalCursor.col < textarea.editBuffer.getEOL().col) textarea.moveCursorRight()
          normalCursor(textarea)
          return
        }
        if (key === "j" || key === "down") textarea.editBuffer.moveCursorDown()
        if (key === "k" || key === "up") textarea.editBuffer.moveCursorUp()
        if (key === "0" || key === "home") textarea.gotoLineStart()
        if (key === "$" || key === "end") textarea.gotoLineEnd()
        if (key === "G") textarea.gotoBufferEnd()
        if (key === "w" || key === "b") {
          const index = textarea.editBuffer.cellOffsetToStringIndex(textarea.cursorOffset)
          const text = textarea.plainText
          const distance =
            key === "w"
              ? (text.slice(index).match(/^(?:[\p{L}\p{N}\p{M}_]+|[^\p{L}\p{N}\p{M}_\s]+)?\s*/u)?.[0].length ?? 0)
              : -(
                  text.slice(0, index).match(/(?:[\p{L}\p{N}\p{M}_]+|[^\p{L}\p{N}\p{M}_\s]+)\s*$/u)?.[0].length ?? index
                )
          textarea.cursorOffset = textarea.editBuffer.stringIndexToCellOffset(index + distance)
        }
        if (key === "x" && textarea.logicalCursor.col < textarea.editBuffer.getEOL().col) textarea.deleteChar()
        if (key === "D") textarea.deleteToLineEnd()
        if (key === "u") textarea.undo()
        if (key === "return") textarea.setCursor(Math.min(textarea.lineCount - 1, textarea.logicalCursor.row + 1), 0)
        normalCursor(textarea)
      },
      { priority: 100 },
    ),
  )

  Keymap.createLayer(() => ({
    mode: "modal",
    target,
    priority: 2,
    enabled: !props.busy,
    commands: [
      { id: "queued_prompt.save", title: "Save queued prompt", run: save },
      {
        id: "queued_prompt.attachments",
        title: "Choose attachments",
        enabled: props.canEditAttachments,
        run: props.onAttachments,
      },
    ],
  }))
  onMount(() => {
    target()?.focus()
    target()?.gotoBufferEnd()
  })
  createEffect(() => {
    const textarea = target()
    if (textarea)
      textarea.traits = { capture: ["escape", "navigate", "submit"], status: mode().toUpperCase(), suspend: props.busy }
  })
  return (
    <DialogLayout
      header={
        <DialogHeader
          title={props.title}
          closeLabel="discard"
          onClose={() => {
            if (!props.busy) props.onCancel()
          }}
        />
      }
      footer={{
        wrap: true,
        actions: {
          primary: [{ title: "save", command: "queued_prompt.save", onTrigger: save, disabled: props.busy }],
          secondary: [
            { title: "discard", key: ":q!", onTrigger: props.onCancel, disabled: props.busy },
            ...(props.canEditAttachments
              ? [
                  {
                    title: "attachments",
                    command: "queued_prompt.attachments",
                    onTrigger: props.onAttachments,
                    disabled: props.busy,
                  },
                ]
              : []),
          ],
        },
      }}
    >
      <text fg={theme.text.muted}>
        {mode() === "insert"
          ? "Enter adds a newline · Esc: NORMAL mode"
          : "i/a/o: insert · h/j/k/l: move · x/dd: delete · u: undo"}
      </text>
      <text fg={theme.text.formfield.base}>
        {command() !== undefined ? `:${command()}` : `-- ${mode().toUpperCase()} -- ${pending()}`}
      </text>
      <textarea
        ref={setTarget}
        initialValue={props.text}
        height={Math.max(3, Math.min(12, Math.floor(dimensions().height * 0.75) - 17))}
        wrapMode="word"
        textColor={theme.text.formfield.base}
        focusedTextColor={theme.text.formfield.base}
        cursorColor={theme.text.base}
        cursorStyle={mode() === "normal" ? { style: "block", blinking: false } : cursorStyle()}
        onPaste={(event) => {
          if (props.busy) return event.preventDefault()
          setCommand(undefined)
          setPending("")
          setMode("insert")
        }}
        onContentChange={() => props.onChange(target()?.plainText ?? props.text)}
      />
      <text fg={props.error ? theme.text.feedback.error.base : theme.text.muted} wrapMode="word">
        {props.error ||
          notice() ||
          (props.busy ? "Saving…" : `${props.attachments} attachments retained. Pastes are editable text.`)}
      </text>
    </DialogLayout>
  )
}
