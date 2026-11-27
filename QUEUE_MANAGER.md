# Native queued-prompt manager

This fork adds a native dialog in the full TUI for editing the session's real pending prompts. No plugin, editor process, model call, or separate queue is involved.

## Run the fork

Use the repository's pinned Bun version (`packageManager` in `package.json`):

```sh
bun install --frozen-lockfile
OPENCODE_FLAGS=queue_manager bun run dev --standalone
```

`--standalone` starts the modified host in a private process, without replacing an installed background service or interrupting its sessions. Local builds use OpenCode's local data channel. This does not upgrade the installed `opencode` executable.

The host and TUI must both come from this fork. A development TUI attached to an older installed host uses the old picker, because that host does not advertise the feature. `queue_manager` defaults on in local/dev builds and off in releases, following the upstream feature-flag policy. Release builds can opt in with `OPENCODE_FLAGS=queue_manager` or `"experimental": { "queue_manager": true }` in `opencode.json`.

To build a standalone TUI binary for the current machine (without the web app):

```sh
cd packages/cli
OPENCODE_CHANNEL=local bun run build --single --skip-install --skip-web-ui
```

On Apple silicon the result is `packages/cli/dist/cli-darwin-arm64/bin/opencode`. Run it with `OPENCODE_FLAGS=queue_manager` and `--standalone`. The binary does not require Bun to be installed.

## Use

Queue prompts normally, then open **`/editqueue`**, **`/queue`**, **Manage queued prompts** in the command palette, or the existing **leader + q** shortcut.

In the full TUI, the default **Queue prompt** shortcut is **Ctrl + X, then Enter** (leader + Enter). **Enter alone steers** the active work instead of queueing a separate follow-up. The manager shows pending queued prompts, not prompts already delivered into the conversation. Its empty state distinguishes loading, fetch failures, and pending steering input; it also displays the configured queue shortcut.

To queue with **Ctrl + Q** as well, merge this setting into `~/.config/opencode/cli.json` (preserving other settings):

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "keybinds": {
    "prompt.queue": "ctrl+q,<leader>return"
  }
}
```

This changes only the Queue prompt shortcut; Enter still steers and `/editqueue` still opens the manager. The TUI watches `cli.json` and applies the change live, without a rebuild or restart.

The commands are available on the start screen and in sessions with an empty queue too; they show an empty-state explanation instead of disappearing.

| In the list      | Action                                            |
| ---------------- | ------------------------------------------------- |
| Up / Down        | Select a prompt                                   |
| Enter            | Edit its full text in a multiline TUI field       |
| Ctrl + Up / Down | Move the selected prompt one position             |
| Ctrl + D         | Delete, with confirmation (defaults to Cancel)    |
| Space            | Mark/unmark prompts for consolidation             |
| Ctrl + G         | Open a combined draft of marked, adjacent prompts |
| Ctrl + U         | Return a prompt to the composer (undo)            |
| Ctrl + Enter     | Steer a prompt into the active work               |
| Escape           | Close the list                                    |

| In the editor | Action                                                     |
| ------------- | ---------------------------------------------------------- |
| Enter         | Insert a newline                                           |
| Ctrl + S      | Save the edit or consolidation                             |
| Ctrl + F      | Choose which attachments to retain (single-prompt editing) |
| Escape        | Discard this draft and return to the list                  |

Attachment selection is keyboard-driven: Enter or Space toggles a file; Escape returns to the editor. Nothing is removed until Ctrl + S. Consolidation retains every attachment; edit the combined prompt afterward to remove individual files. All command bindings are configurable in `cli.json` under `keybinds` (`queued_prompt.*`). The compact `mini` interface keeps its existing picker; this feature is in the full TUI.

## Delivery and preservation

- **Active work is never interrupted. Queue delivery continues normally while the manager is open.** The list updates live. Saving a draft whose prompt has already been delivered reports a conflict and leaves the draft visible, rather than duplicating the prompt.
- Edits, deletions, moves, and consolidations are durable, atomic inbox operations serialized with prompt delivery. Changes save per operation, not on closing the manager. Conflicting edits from another client are rejected using opaque revisions.
- Pasted text is shown in full, rather than a paste placeholder. Text changes preserve file/image bytes, agent/skill attachments, and metadata. Attachment mention offsets are removed when text is rewritten because old offsets no longer describe the text.
- Consolidation is manual text editing, not an AI summary. It preserves all files, agents, and skills. Prompts must be adjacent in actual queue order and have identical metadata. Non-user items (synthetic input, compaction, and directory moves) are barriers: reordering and consolidation cannot cross them.
- Escape cancels a draft, not earlier saved operations. A failed save keeps the draft open. If a save's response is lost, inspect the refreshed queue before retrying; edits are revision-checked, not blindly resubmitted.

## Focused verification

```sh
cd packages/core
bun run script/test.ts test/session-prompt.test.ts
cd ../server
bun test test/session-queue.test.ts test/flag.test.ts
cd ../client
bun test test/solid-inbox-race.test.ts
cd ../tui
bun test --timeout 30000 test/component/dialog-queue.test.tsx
```

After changing the protocol, regenerate the SDK with `bun run generate` in `packages/client`. The canonical repository-wide verification is `bun run check` from the root.
