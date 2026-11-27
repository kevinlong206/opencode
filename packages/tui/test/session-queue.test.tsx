import { expect, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import { Schema } from "effect"
import { SessionInbox } from "@opencode/schema/session-inbox"
import { createAppFixture } from "./fixture/app"
import { directory, json } from "./fixture/tui-client"

test.each([
  { route: "home", command: "editqueue" },
  { route: "home", command: "queue" },
  { route: "empty", command: "editqueue" },
  { route: "empty", command: "queue" },
  { route: "queued", command: "editqueue" },
])("/$command is discoverable and opens the queue on the $route screen", async ({ route, command }) => {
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
  await setup.waitForFrame((frame) => frame.includes(`/${command}`) && frame.includes("Manage queued prompts"))
  setup.mockInput.pressEnter()
  await setup.waitForFrame(
    (frame) =>
      frame.includes("Queued prompts") &&
      frame.includes(route === "queued" ? "Find this queued task" : "No queued prompts"),
  )
  expect(writes).toEqual([])
})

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
  setup.mockInput.pressKey("s", { ctrl: true })
  const edit = await saved.promise
  expect(edit).toMatchObject({
    type: "edit",
    sources: [{ id: "msg_queued", revision: "Queued task with pasted context" }],
  })
  expect(text).toContain("Updated ")
  await setup.waitForFrame((frame) => frame.includes("Queued prompts") && frame.includes("Updated"))
  expect(
    calls.some((call) => call.includes("/interrupt") || call.includes("/prompt") || call.startsWith("DELETE")),
  ).toBe(false)
})
