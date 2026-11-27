/** @jsxImportSource @opentui/solid */
import { TextareaRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { expect, test } from "bun:test"
import path from "node:path"
import { createSignal, onMount } from "solid-js"
import type { SessionInbox } from "@opencode/schema/session-inbox"
import { SessionMessage } from "@opencode/schema/session-message"
import { DialogQueue, type QueuedPrompt } from "../../src/component/dialog-queue"
import { ConfigProvider } from "../../src/config"
import { Keymap } from "../../src/context/keymap"
import { ThemeProvider } from "../../src/context/theme"
import { DialogProvider, useDialog } from "../../src/ui/dialog"
import { ToastProvider } from "../../src/ui/toast"
import { emptyThemeSource, tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

const prompts: QueuedPrompt[] = [
  {
    id: "msg_first",
    text: "First prompt\n\npasted context",
    revision: "first-revision",
    payload: {
      text: "First prompt\n\npasted context",
      files: [{ data: "AA==", mime: "image/png", source: { type: "inline" }, name: "screenshot.png" }],
    },
  },
  { id: "msg_second", text: "Second prompt", revision: "second-revision", payload: { text: "Second prompt" } },
  { id: "msg_third", text: "Third prompt", revision: "third-revision", payload: { text: "Third prompt" } },
]

async function fixture(
  root: string,
  width = 100,
  fail = false,
  options: {
    newDesigns?: boolean
    fullActions?: boolean
    initial?: QueuedPrompt[]
    loading?: boolean
    loadError?: string
    steering?: number
    height?: number
  } = {},
) {
  const mutations: SessionInbox.QueueEdit[] = []
  const [items, update] = createSignal(options.initial ?? prompts)
  function Open() {
    const dialog = useDialog()
    onMount(() =>
      dialog.replace(() => (
        <DialogQueue
          prompts={items()}
          loading={options.loading}
          loadError={options.loadError}
          steering={options.steering}
          onUndo={options.fullActions ? () => {} : undefined}
          onSteer={options.fullActions ? () => {} : undefined}
          onMutate={async (edit) => {
            mutations.push(edit)
            if (fail) throw new Error("Prompt already delivered; draft was not saved")
          }}
        />
      )),
    )
    return null
  }
  const app = await testRender(
    () => (
      <TestTuiContexts directory={root} paths={{ home: root, state: path.join(root, "state"), worktree: root }}>
        <ConfigProvider
          config={createTuiResolvedConfig({ experimental: { "new-designs": options.newDesigns ?? false } })}
        >
          <Keymap.Provider>
            <ThemeProvider mode="dark" source={emptyThemeSource}>
              <ToastProvider>
                <DialogProvider>
                  <Open />
                </DialogProvider>
              </ToastProvider>
            </ThemeProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width, height: options.height ?? 36, kittyKeyboard: true },
  )
  app.renderer.start()
  await app.waitForFrame((frame) => frame.includes("Queued prompts"))
  return { app, mutations, update }
}

test.each([
  { width: 100, newDesigns: true },
  { width: 44, newDesigns: true },
  { width: 100, newDesigns: false },
  { width: 44, newDesigns: false },
])("all queue actions remain horizontal and visible (%j)", async (options) => {
  await using tmp = await tmpdir()
  const setup = await fixture(tmp.path, options.width, false, { ...options, fullActions: true })
  try {
    const frame = setup.app.captureCharFrame()
    for (const label of ["mark", "move up", "move down", "delete", "consolidate", "to composer", "steer", "edit"])
      expect(frame).toContain(label)
    expect(frame.split("\n").some((line) => /^\s*[a-z]\s*$/.test(line))).toBe(false)
  } finally {
    setup.app.renderer.destroy()
  }
})

test.each([true, false])("an empty queue has no unusable action footer with new-designs=%s", async (newDesigns) => {
  await using tmp = await tmpdir()
  const setup = await fixture(tmp.path, 100, false, { newDesigns, fullActions: true, initial: [] })
  try {
    const frame = setup.app.captureCharFrame()
    expect(frame).toContain("No queued prompts are pending")
    expect(frame).toContain("Enter steers instead")
    expect(frame).not.toContain("consolidate")
    expect(frame).not.toContain("move up")
    expect(frame).not.toContain("to composer")
  } finally {
    setup.app.renderer.destroy()
  }
})

test.each([
  { loading: true, expected: "Loading queued prompts" },
  { loadError: "offline", expected: "Unable to load the queue: offline" },
  { steering: 2, expected: "2 pending steering message(s)" },
])("loading, errors, and steering input are distinct from an empty queue (%j)", async (options) => {
  await using tmp = await tmpdir()
  const setup = await fixture(tmp.path, 100, false, { ...options, initial: [], newDesigns: true })
  try {
    expect(setup.app.captureCharFrame()).toContain(options.expected)
    expect(setup.app.captureCharFrame()).not.toContain("No queued prompts are pending")
  } finally {
    setup.app.renderer.destroy()
  }
})

test.each([100, 44])(
  "queue manager renders a native numbered list at width %s and preserves IDs when moving",
  async (width) => {
    await using tmp = await tmpdir()
    const setup = await fixture(tmp.path, width)
    try {
      expect(setup.app.captureCharFrame()).toContain("1. First prompt")
      setup.app.mockInput.pressArrow("down")
      setup.app.mockInput.pressKey("k", { shift: true })
      await setup.app.waitFor(() => setup.mutations.length === 1)
      expect(setup.mutations).toEqual([
        { type: "up", sources: [{ id: SessionMessage.ID.make("msg_second"), revision: "second-revision" }] },
      ])
      setup.app.mockInput.pressKey("j", { shift: true })
      await setup.app.waitFor(() => setup.mutations.length === 2)
      expect(setup.mutations[1]).toMatchObject({ type: "down", sources: [{ id: "msg_second" }] })
    } finally {
      setup.app.renderer.destroy()
    }
  },
)

test("Enter opens the editor, :q! discards, and Ctrl+S explicitly saves text and retained attachments", async () => {
  await using tmp = await tmpdir()
  const setup = await fixture(tmp.path)
  try {
    setup.app.mockInput.pressEnter()
    await setup.app.waitFor(() => setup.app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    await setup.app.waitForFrame((frame) => frame.includes("Edit queued prompt"))
    setup.app.mockInput.pressEscape()
    await setup.app.waitForFrame((frame) => frame.includes("-- NORMAL --"))
    await setup.app.mockInput.typeText(":q!")
    setup.app.mockInput.pressEnter()
    await setup.app.waitForFrame((frame) => frame.includes("Queued prompts"))
    expect(setup.mutations).toEqual([])
    setup.app.mockInput.pressEnter()
    await setup.app.waitFor(() => setup.app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    await setup.app.mockInput.typeText("Edited ")
    setup.app.mockInput.pressKey("s", { ctrl: true })
    await setup.app.waitFor(() => setup.mutations.length === 1)
    expect(setup.mutations[0]).toMatchObject({
      type: "edit",
      files: [0],
      sources: [{ id: "msg_first", revision: "first-revision" }],
    })
    expect(setup.mutations[0]?.type === "edit" ? setup.mutations[0].text : "").toContain("Edited ")
    expect(setup.mutations[0]?.type === "edit" ? setup.mutations[0].text : "").toContain("pasted context")
  } finally {
    setup.app.renderer.destroy()
  }
})

test("Enter really inserts multiple lines instead of submitting or saving the editor", async () => {
  await using tmp = await tmpdir()
  const setup = await fixture(tmp.path)
  try {
    setup.app.mockInput.pressEnter()
    await setup.app.waitFor(() => setup.app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    setup.app.mockInput.pressEnter()
    await setup.app.mockInput.typeText("new line one")
    setup.app.mockInput.pressEnter()
    await setup.app.mockInput.typeText("new line two")
    expect(setup.app.renderer.currentFocusedEditor?.plainText).toEndWith("\nnew line one\nnew line two")
    expect(setup.mutations).toEqual([])
    setup.app.mockInput.pressKey("s", { ctrl: true })
    await setup.app.waitFor(() => setup.mutations.length === 1)
    expect(setup.mutations[0]?.type === "edit" ? setup.mutations[0].text : "").toEndWith("\nnew line one\nnew line two")
  } finally {
    setup.app.renderer.destroy()
  }
})

test("basic Vim motions, insertion, line deletion, undo/redo, and :wq operate on the native buffer", async () => {
  await using tmp = await tmpdir()
  const text = "alpha beta\nsecond line\nlast"
  const setup = await fixture(tmp.path, 100, false, { initial: [{ ...prompts[0], text, payload: { text } }] })
  try {
    setup.app.mockInput.pressEnter()
    await setup.app.waitFor(() => setup.app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    setup.app.mockInput.pressEscape()
    await setup.app.waitForFrame((frame) => frame.includes("-- NORMAL --"))
    await setup.app.mockInput.typeText("ggw")
    expect(setup.app.renderer.currentFocusedEditor?.logicalCursor).toMatchObject({ row: 0, col: 6 })
    await setup.app.mockInput.typeText("bljk0$a!")
    expect(setup.app.renderer.currentFocusedEditor?.plainText).toBe("alpha beta!\nsecond line\nlast")
    setup.app.mockInput.pressEscape()
    await setup.app.mockInput.typeText("dd")
    expect(setup.app.renderer.currentFocusedEditor?.plainText).toBe("second line\nlast")
    await setup.app.mockInput.typeText("u")
    expect(setup.app.renderer.currentFocusedEditor?.plainText).toBe("alpha beta!\nsecond line\nlast")
    setup.app.mockInput.pressKey("r", { ctrl: true })
    expect(setup.app.renderer.currentFocusedEditor?.plainText).toBe("second line\nlast")
    await setup.app.mockInput.typeText("oinserted")
    expect(setup.app.renderer.currentFocusedEditor?.plainText).toBe("second line\ninserted\nlast")
    setup.app.mockInput.pressEscape()
    await setup.app.mockInput.typeText(":wq")
    setup.app.mockInput.pressEnter()
    await setup.app.waitFor(() => setup.mutations.length === 1)
    expect(setup.mutations[0]).toMatchObject({ type: "edit", text: "second line\ninserted\nlast" })
  } finally {
    setup.app.renderer.destroy()
  }
})

test("Vim edits respect Unicode graphemes and leave attachments intact", async () => {
  await using tmp = await tmpdir()
  const text = "é🙂 first\n東京 tail"
  const setup = await fixture(tmp.path, 100, false, {
    initial: [{ ...prompts[0], text, payload: { ...prompts[0].payload, text } }],
  })
  try {
    setup.app.mockInput.pressEnter()
    await setup.app.waitFor(() => setup.app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    setup.app.mockInput.pressEscape()
    await setup.app.mockInput.typeText("gglx")
    expect(setup.app.renderer.currentFocusedEditor?.plainText).toBe("é first\n東京 tail")
    await setup.app.mockInput.typeText(":wq")
    setup.app.mockInput.pressEnter()
    await setup.app.waitFor(() => setup.mutations.length === 1)
    expect(setup.mutations[0]).toMatchObject({ type: "edit", text: "é first\n東京 tail", files: [0] })
  } finally {
    setup.app.renderer.destroy()
  }
})

test("NORMAL keys do not become prompt text and a multiline paste reenters INSERT", async () => {
  await using tmp = await tmpdir()
  const setup = await fixture(tmp.path)
  try {
    setup.app.mockInput.pressEnter()
    await setup.app.waitFor(() => setup.app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    const original = setup.app.renderer.currentFocusedEditor?.plainText
    setup.app.mockInput.pressEscape()
    await setup.app.mockInput.typeText("zz?")
    setup.app.mockInput.pressEscape()
    expect(setup.app.renderer.currentFocusedEditor?.plainText).toBe(original)
    await setup.app.mockInput.pasteBracketedText("👩‍💻\nnew pasted line")
    await setup.app.waitForFrame((frame) => frame.includes("-- INSERT --"))
    expect(setup.app.renderer.currentFocusedEditor?.plainText).toContain("👩‍💻\nnew pasted line")
    const pasted = setup.app.renderer.currentFocusedEditor?.plainText
    setup.app.mockInput.pressCtrlC()
    expect(setup.app.renderer.currentFocusedEditor?.plainText).toBe(pasted)
    await setup.app.waitForFrame((frame) => frame.includes("-- NORMAL --"))
    setup.app.mockInput.pressKey("s", { ctrl: true })
    await setup.app.waitFor(() => setup.mutations.length === 1)
    expect(setup.mutations[0]).toMatchObject({ type: "edit", files: [0] })
  } finally {
    setup.app.renderer.destroy()
  }
})

test.each([
  { width: 44, height: 24 },
  { width: 100, height: 24 },
])("Vim mode and save controls fit a short editor (%j)", async (size) => {
  await using tmp = await tmpdir()
  const setup = await fixture(tmp.path, size.width, false, { height: size.height, newDesigns: true })
  try {
    setup.app.mockInput.pressEnter()
    const frame = await setup.app.waitForFrame((frame) => frame.includes("-- INSERT --"))
    expect(frame).toContain("save")
    expect(frame).toContain("attachments")
    expect(frame).toContain(":q!")
  } finally {
    setup.app.renderer.destroy()
  }
})

test("attachment removal is explicit and stays local until Save", async () => {
  await using tmp = await tmpdir()
  const setup = await fixture(tmp.path)
  try {
    setup.app.mockInput.pressEnter()
    await setup.app.waitFor(() => setup.app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    setup.app.mockInput.pressKey("f", { ctrl: true })
    await setup.app.waitForFrame((frame) => frame.includes("Keep attachments") && frame.includes("[x] screenshot.png"))
    setup.app.mockInput.pressEnter()
    await setup.app.waitForFrame((frame) => frame.includes("[ ] screenshot.png"))
    expect(setup.mutations).toEqual([])
    setup.app.mockInput.pressEscape()
    await setup.app.waitFor(() => setup.app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    setup.app.mockInput.pressKey("s", { ctrl: true })
    await setup.app.waitFor(() => setup.mutations.length === 1)
    expect(setup.mutations[0]).toMatchObject({ type: "edit", files: [] })
  } finally {
    setup.app.renderer.destroy()
  }
})

test("Space marks adjacent prompts and consolidation opens an editable draft with all attachments", async () => {
  await using tmp = await tmpdir()
  const setup = await fixture(tmp.path)
  try {
    setup.app.mockInput.pressKey(" ")
    setup.app.mockInput.pressArrow("down")
    setup.app.mockInput.pressKey(" ")
    setup.app.mockInput.pressKey("g", { ctrl: true })
    await setup.app.waitFor(() => setup.app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    await setup.app.waitForFrame((frame) => frame.includes("Consolidate 2 prompts"))
    expect(setup.mutations).toEqual([])
    setup.app.mockInput.pressKey("s", { ctrl: true })
    await setup.app.waitFor(() => setup.mutations.length === 1)
    expect(setup.mutations).toEqual([
      {
        type: "merge",
        sources: [
          { id: SessionMessage.ID.make("msg_first"), revision: "first-revision" },
          { id: SessionMessage.ID.make("msg_second"), revision: "second-revision" },
        ],
        text: "First prompt\n\npasted context\n\nSecond prompt",
      },
    ])
  } finally {
    setup.app.renderer.destroy()
  }
})

test("deletion requires confirmation and defaults to Cancel", async () => {
  await using tmp = await tmpdir()
  const setup = await fixture(tmp.path)
  try {
    setup.app.mockInput.pressKey("d", { ctrl: true })
    await setup.app.waitForFrame((frame) => frame.includes("Delete queued prompt?"))
    setup.app.mockInput.pressEnter()
    await setup.app.waitForFrame((frame) => frame.includes("Queued prompts"))
    expect(setup.mutations).toEqual([])
    setup.app.mockInput.pressKey("d", { ctrl: true })
    await setup.app.waitForFrame((frame) => frame.includes("Delete queued prompt?"))
    setup.app.mockInput.pressArrow("down")
    setup.app.mockInput.pressEnter()
    await setup.app.waitFor(() => setup.mutations.length === 1)
    expect(setup.mutations[0]).toMatchObject({ type: "delete", sources: [{ id: "msg_first" }] })
  } finally {
    setup.app.renderer.destroy()
  }
})

test("a delivery conflict retains the editor and draft even when the live list becomes empty", async () => {
  await using tmp = await tmpdir()
  const setup = await fixture(tmp.path, 100, true)
  try {
    setup.app.mockInput.pressEnter()
    await setup.app.waitFor(() => setup.app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    await setup.app.mockInput.typeText("Keep this draft ")
    setup.update([])
    setup.app.mockInput.pressKey("s", { ctrl: true })
    await setup.app.waitForFrame((frame) => frame.includes("Prompt already delivered"))
    expect(setup.app.captureCharFrame()).toContain("Edit queued prompt")
    expect(setup.app.renderer.currentFocusedEditor?.plainText).toContain("Keep this draft ")
  } finally {
    setup.app.renderer.destroy()
  }
})
