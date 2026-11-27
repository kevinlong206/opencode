import { expect, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import { Schema } from "effect"
import { SessionInbox } from "@opencode/schema/session-inbox"
import type { SessionInboxUser } from "@opencode/client"
import { createAppFixture } from "./fixture/app"
import { directory, json } from "./fixture/tui-client"

test.each(["leader+enter", "ctrl+q"] as const)(
  "the Queue prompt key %s sends queue delivery and the admitted prompt appears in /editqueue",
  async (key) => {
    const session = {
      id: "ses_keyboard_queue",
      title: "Keyboard queue",
      projectID: "proj_test",
      location: { directory },
      agent: "build",
      model: { providerID: "demo", id: "queue-model" },
      time: { created: 1, updated: 1 },
    }
    const pending: SessionInboxUser[] = []
    const accepted = Promise.withResolvers<SessionInboxUser>()
    const Input = Schema.Struct({ id: Schema.String, text: Schema.String, delivery: SessionInbox.Delivery })
    await using setup = await createAppFixture({
      width: 100,
      height: 36,
      args: { sessionID: session.id },
      config: {
        animations: false,
        experimental: { "new-designs": true },
        keybinds: { "prompt.queue": "ctrl+q,<leader>return" },
      },
      fetch: async (url, request) => {
        const location = { directory, project: { id: "proj_test", directory, canonical: directory } }
        if (url.pathname === "/api/session") return json({ data: [session], cursor: {} })
        if (url.pathname === "/api/session/active") return json({ data: { [session.id]: { type: "running" } } })
        if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
        if (url.pathname === `/api/session/${session.id}/message`) return json({ data: [], cursor: {} })
        if (url.pathname === "/api/agent")
          return json({ location, data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }] })
        if (url.pathname === "/api/provider") return json({ location, data: [{ id: "demo", name: "Demo" }] })
        if (url.pathname === "/api/model")
          return json({
            location,
            data: [
              {
                id: "queue-model",
                providerID: "demo",
                name: "Queue model",
                variants: [],
                cost: [],
                time: { released: 0 },
              },
            ],
          })
        if (url.pathname === "/api/experimental/flag") return json({ location, data: { queue_manager: true } })
        if (url.pathname === `/api/session/${session.id}/inbox`) return json({ data: pending })
        if (url.pathname === `/api/session/${session.id}/agent`) return new Response(null, { status: 204 })
        if (url.pathname === `/api/session/${session.id}/prompt`) {
          const input = Schema.decodeUnknownSync(Input)(await request.json())
          const item: SessionInboxUser = {
            id: input.id,
            sessionID: session.id,
            type: "user",
            delivery: input.delivery,
            payload: { text: input.text },
            time: { created: 2 },
            experimental: { revision: "pending" },
          }
          pending.push(item)
          accepted.resolve(item)
          return json({ data: item })
        }
        return undefined
      },
    })
    await setup.ready
    await setup.waitForFrame(
      (frame) => frame.includes("Queue model") && setup.renderer.currentFocusedEditor instanceof TextareaRenderable,
    )
    await setup.mockInput.typeText("Keep this keyboard-queued task")
    if (key === "ctrl+q") setup.mockInput.pressKey("q", { ctrl: true })
    if (key === "leader+enter") {
      setup.mockInput.pressKey("x", { ctrl: true })
      setup.mockInput.pressEnter()
    }
    const item = await accepted.promise
    expect(item.delivery).toBe("queue")
    await setup.waitForFrame(
      () =>
        setup.renderer.currentFocusedEditor instanceof TextareaRenderable &&
        setup.renderer.currentFocusedEditor.plainText === "",
    )
    await setup.mockInput.typeText("/editqueue")
    await setup.waitForFrame((frame) => frame.includes("/editqueue") && frame.includes("Manage queued prompts"))
    setup.mockInput.pressEnter()
    await setup.waitForFrame(
      (frame) => frame.includes("Queued prompts") && frame.includes("1. Keep this keyboard-queued task"),
    )
    expect(pending).toHaveLength(1)
  },
)

test.each([
  { route: "home", command: "editqueue" },
  { route: "home", command: "queue" },
  { route: "empty", command: "editqueue" },
  { route: "empty", command: "queue" },
  { route: "queued", command: "editqueue" },
  { route: "queued", command: "queue" },
  { route: "home", command: "queue", direct: true },
  { route: "empty", command: "queue", direct: true },
])(
  "/$command is discoverable and opens the queue on the $route screen (direct=$direct)",
  async ({ route, command, direct }) => {
    const session = {
      id: "ses_discover_queue",
      title: "Queue discovery",
      projectID: "proj_test",
      location: { directory },
      time: { created: 1, updated: 1 },
    }
    const writes: string[] = []
    await using setup = await createAppFixture({
      width: 100,
      height: 36,
      args: route === "home" ? {} : { sessionID: session.id },
      fetch: (url, request) => {
        // The session footer reads its goal through a read-only POST RPC during mount.
        if (request.method !== "GET" && url.pathname !== "/api/rpc/opencode.goal/get")
          writes.push(`${request.method} ${url.pathname}`)
        if (url.pathname === "/api/session") return json({ data: route === "home" ? [] : [session], cursor: {} })
        if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
        if (url.pathname === `/api/session/${session.id}/message`) return json({ data: [], cursor: {} })
        if (url.pathname === "/api/experimental/flag")
          return json({ location: { directory }, data: { queue_manager: true } })
        if (url.pathname === "/api/command")
          return json({
            location: { directory },
            data: [
              { name: "queue", description: "SERVER COMMAND MUST BE SHADOWED" },
              { name: "editqueue", description: "SERVER COMMAND MUST BE SHADOWED" },
              { name: "queue_remote", description: "Nonconflicting server command" },
              { name: "editqueue_remote", description: "Nonconflicting server command" },
            ],
          })
        if (url.pathname === `/api/session/${session.id}/inbox`)
          return json({
            data:
              route === "queued"
                ? [
                    {
                      id: "msg_discover_queue",
                      sessionID: session.id,
                      time: { created: 2 },
                      type: "user",
                      delivery: "queue",
                      payload: { text: "Find this queued task" },
                      experimental: { revision: "before" },
                    },
                  ]
                : [],
          })
        return undefined
      },
    })
    await setup.ready
    await setup.waitForFrame(() => setup.renderer.currentFocusedEditor instanceof TextareaRenderable)
    await setup.mockInput.typeText(`/${command}`)
    const menu = await setup.waitForFrame(
      (frame) => frame.includes(`/${command}_remote`) && frame.includes("Manage queued prompts"),
    )
    expect(menu).not.toContain("SERVER COMMAND MUST BE SHADOWED")
    if (direct) setup.mockInput.pressEscape()
    setup.mockInput.pressEnter()
    const frame = await setup.waitForFrame(
      (frame) =>
        frame.includes("Queued prompts") &&
        frame.includes(route === "queued" ? "Find this queued task" : "No queued prompts"),
    )
    if (route !== "queued") expect(frame).not.toContain("the Queue prompt shortcut")
    expect(writes).toEqual([])
  },
)

test("the full TUI opens the queue while busy and saves edits without interrupting or resubmitting a prompt", async () => {
  const session = {
    id: "ses_queue",
    title: "Queue test",
    projectID: "proj_test",
    location: { directory },
    time: { created: 1, updated: 1 },
  }
  const calls: string[] = []
  const saved = Promise.withResolvers<SessionInbox.QueueEdit>()
  const flags = Promise.withResolvers<void>()
  let text = "Queued task with pasted context"
  await using setup = await createAppFixture({
    width: 100,
    height: 36,
    args: { sessionID: session.id },
    fetch: async (url, request) => {
      calls.push(`${request.method} ${url.pathname}`)
      if (url.pathname === "/api/session") return json({ data: [session], cursor: {} })
      if (url.pathname === "/api/session/active") return json({ data: { [session.id]: { type: "running" } } })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
      if (url.pathname === `/api/session/${session.id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === "/api/experimental/flag") {
        await flags.promise
        return json({ location: { directory }, data: { queue_manager: true } })
      }
      if (url.pathname === `/api/session/${session.id}/inbox`)
        return json({
          data: [
            {
              id: "msg_queued",
              sessionID: session.id,
              time: { created: 2 },
              type: "user",
              delivery: "queue",
              payload: { text },
              experimental: { revision: text },
            },
          ],
        })
      if (url.pathname === `/api/experimental/session/${session.id}/inbox/edit`) {
        const edit = Schema.decodeUnknownSync(SessionInbox.QueueEdit)(await request.json())
        if (edit.type === "edit") text = edit.text
        saved.resolve(edit)
        return new Response(null, { status: 204 })
      }
      return undefined
    },
  })
  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("queued"))
  setup.mockInput.pressKey("x", { ctrl: true })
  setup.mockInput.pressKey("q")
  // Open the manager before capabilities arrive: Enter must never briefly mean "steer" on a cold connection.
  flags.resolve()
  await setup.waitForFrame((frame) => frame.includes("Queued prompts") && frame.includes("consolidate"))
  setup.mockInput.pressEnter()
  await setup.waitForFrame(
    (frame) =>
      frame.includes("Edit queued prompt") && setup.renderer.currentFocusedEditor instanceof TextareaRenderable,
  )
  await setup.mockInput.typeText("Updated ")
  setup.mockInput.pressEnter()
  await setup.mockInput.typeText("Second edited line")
  setup.mockInput.pressKey("s", { ctrl: true })
  const edit = await saved.promise
  expect(edit).toMatchObject({
    type: "edit",
    sources: [{ id: "msg_queued", revision: "Queued task with pasted context" }],
  })
  expect(text).toContain("Updated ")
  expect(text).toContain("\nSecond edited line")
  await setup.waitForFrame((frame) => frame.includes("Queued prompts") && frame.includes("Updated"))
  expect(
    calls.some((call) => call.includes("/interrupt") || call.includes("/prompt") || call.startsWith("DELETE")),
  ).toBe(false)
})
