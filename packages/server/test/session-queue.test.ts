import { expect } from "bun:test"
import { Effect, Schema } from "effect"
import { Flag } from "@opencode/core/flag"
import { Session } from "@opencode/schema/session"
import { SessionInbox } from "@opencode/schema/session-inbox"
import { it } from "../../core/test/lib/effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { ServerFetch } from "../src/fetch"

const Created = Schema.Struct({ data: Schema.toEncoded(Session.Info) })
const Pending = Schema.Struct({ data: Schema.Array(Schema.toEncoded(SessionInbox.Info)) })

it.live("edits queued prompts through HTTP and reports stale and unknown-session conflicts", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-queue-api-")
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      config: { directory: tmp.path, claude: false },
      fs: { filewatcher: false },
      models: { fetch: false },
    }).pipe(Effect.provideService(Flag.Overrides, "queue_manager"))
    const request = (path: string, method = "GET", body?: unknown) =>
      Effect.promise(() =>
        handler(
          new Request(`http://opencode.local${path}`, {
            method,
            headers: { "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
          }),
        ),
      )
    const created = yield* request("/api/session", "POST", { location: { directory: tmp.path } })
    const sessionID = Schema.decodeUnknownSync(Created)(yield* Effect.promise(() => created.json())).data.id
    expect(
      (yield* request(`/api/session/${sessionID}/prompt`, "POST", {
        text: "Original",
        delivery: "queue",
        resume: false,
      })).status,
    ).toBe(200)
    const response = yield* request(`/api/session/${sessionID}/inbox`)
    const item = Schema.decodeUnknownSync(Pending)(yield* Effect.promise(() => response.json())).data[0]
    if (!item?.experimental?.revision) throw new Error("Missing pending revision")
    const edit = { type: "edit", sources: [{ id: item.id, revision: item.experimental.revision }], text: "Edited" }
    const endpoint = `/api/experimental/session/${sessionID}/inbox/edit`
    expect((yield* request(endpoint, "POST", edit)).status).toBe(204)
    const updated = yield* request(`/api/session/${sessionID}/inbox`)
    expect(Schema.decodeUnknownSync(Pending)(yield* Effect.promise(() => updated.json())).data).toMatchObject([
      { id: item.id, payload: { text: "Edited" }, delivery: "queue" },
    ])
    expect((yield* request(endpoint, "POST", edit)).status).toBe(409)
    expect((yield* request(endpoint, "POST", { ...edit, type: "nonsense" })).status).toBe(400)
    expect((yield* request("/api/experimental/session/ses_unknown/inbox/edit", "POST", edit)).status).toBe(404)
  }),
)

it.live("gates queue editing behind the queue_manager feature flag", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-queue-disabled-")
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      config: { directory: tmp.path, claude: false },
      fs: { filewatcher: false },
      models: { fetch: false },
    }).pipe(Effect.provideService(Flag.Overrides, "-queue_manager"))
    const created = yield* Effect.promise(() =>
      handler(
        new Request("http://opencode.local/api/session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ location: { directory: tmp.path } }),
        }),
      ),
    )
    const sessionID = Schema.decodeUnknownSync(Created)(yield* Effect.promise(() => created.json())).data.id
    const result = yield* Effect.promise(() =>
      handler(
        new Request(`http://opencode.local/api/experimental/session/${sessionID}/inbox/edit`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "delete", sources: [] }),
        }),
      ),
    )
    expect(result.status).toBe(503)
  }),
)
