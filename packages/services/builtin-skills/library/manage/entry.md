# manage — Space & Node Management

manage handles the space/directory tree, permissions, node comments, moving (within or across spaces) and renaming nodes, and image-to-link conversion. Search the library → the `library_search` tool; attach files to a node → `../attachment/entry.md`.

## Route here for

1. List visible spaces → `space.workspace.list-user-spaces`
2. List spaces linked to the current channel → `space.workspace.list-channel-spaces`
3. Create a team space → `space.workspace.create-space`
4. Create a folder (organize into groups) → `manage/create_folder.py`
5. Browse a directory → `space.workspace.list-nodes`
6. Look up a node's info → `space.workspace.node-info`
7. Look up collaborators or permission roles → `space.permission.collaborators`
8. Resolve a person's name into an @-able member id (before writing `<Mention>`) → `manage/search_members.py`
9. Read node comments → `manage/get_node_comments.py`
10. Move a node, within a space or across spaces → `space.workspace.move-node`
11. Rename a node → `space.workspace.rename-node`
12. Convert an image to a public link → `manage/upload_image.py`
13. Attach a file to an existing node → `../attachment/entry.md`
14. Fetch an attachment's download link → `../attachment/entry.md`. Exporting a doc, database, or page as a file is `../export/entry.md`
15. Create / import / upload / store with no explicit target → `filing/entry.md`
16. User asks to organize / tidy / archive a space → `filing/organize.md`
17. "What was I looking at" / continue from a recently opened node → `space.workspace.recent-nodes`
18. List the history versions of a doc or page → `space.history.list-versions`
19. Read a specific version's content (for diff / reference) → `space.history.get-version`
20. Roll a doc or page back to a history version → `space.history.revert-version` (overwrite write; read-back + confirm first)
21. Leave / reply to a comment on a doc → `space.workspace.add-node-comment`; mark a comment thread resolved → `space.workspace.resolve-node-comment`
22. Grant, change, or remove one member's permission on a node or space → `space.permission.set-member-permission`
    22a. After the user confirmed, authorize + notify people @-mentioned in a doc → "@-mention confirm" section below (`manage/mention_confirm.py`)
23. Generate an invite link with a role for a node → `space.permission.create-invite-link`

Call `space.*` APIs through `space_api.py` at the skill root. Run `space_api.py <api-name> --help` when a parameter is unclear.

## Commands

### `space.workspace.list-user-spaces`

Default page is 50, max 100. Pass `--limit 100`. While `data.hasMore` is true, call again with `--offset` = previous `data.offset` + `data.limit` and concatenate `data.spaces[]`. One page is never the full list.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.list-user-spaces --limit 100
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.list-user-spaces --limit 100 --offset 100
```

Read `spaceId`, `title`, `category`, `role` from `data.spaces[]`. Bucket by `category` into "我的资料 / 团队空间"; stop on any other value. Show `title` by default; show `role` only when the user asks about permissions. No results → say no library location was found.

### `space.workspace.list-channel-spaces`

Use when the user asks, in a session or group chat, which spaces the current channel is linked to / which libraries this group has bound. No params.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.list-channel-spaces
```

Read `data.spaces[].{spaceId,title,url}`. Show `title` together with the backend-returned `url`; no results → say the current session has no library space linked yet.

### `space.workspace.create-space`

`--title` optional (omitted → unnamed team space). Always lands in a team space; create it and show the final name.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.create-space --title "我的团队空间"
```

Returns `data.space`; `category=team`, `role=owner`. Reuse the returned `spaceId`; show `title` (an empty string is "未命名空间") and `/space/s/{spaceId}`; show the raw ID only if asked.

### `manage/create_folder.py`

A folder is a pure container node with no body; move existing nodes into it with `move-node`, or point `--parent-id` at it in `doc/create_doc.py` / `import-local-file`.

`--title` required (plain text); `--space-id` omitted → default space; `--parent-id` omitted → space top level, given → subfolder there.

```bash
# create a folder at the top level of the default space
python3 "${CODEBUDDY_SKILL_DIR}/manage/create_folder.py" --title "项目资料"

# create a subfolder under a given parent node
python3 "${CODEBUDDY_SKILL_DIR}/manage/create_folder.py" \
    --title "会议纪要" --space-id "<spaceId>" --parent-id "<parentNodeId>"
```

On success, read `nodeBlockId`, `nodeKind`, `url` from `KS_FOLDER_CREATE`; pass `KS_USER_REPLY` through as-is, show `url`, never the internal node ID.

Organize-into-a-folder ask that finds same-name folders already present (empty ones included) → don't create another and don't stop to ask: reuse one (the first match) as the mount target, `move-node` the documents in, and confirm where they landed. Redundant duplicates may be offered as cleanup afterwards — a suggestion in the receipt, never a gate before filing.

### `space.workspace.list-nodes`

Content questions — search, find, summarize, analyze, evaluate, overview — go to the `library_search` tool instead; `list-nodes` is for structural listing and organize/file flows only.

`--space-id` names the target space; `--parent-node-id` names the parent. Listing a specific node's children needs both that node's `spaceId` and its `parentNodeId`; given only a `nodeId`, resolve `data.node.spaceId` via `node-info` first. Neither given → lists the root of 我的资料.

Default page is 50, max 100. Pass `--limit 100`. While `data.hasMore` is true, call again with `--offset` = previous `data.offset` + `data.limit` and concatenate `data.nodes[]`. One page is never the full directory.

```bash
# list the root of a given space
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.list-nodes --space-id "<spaceId>" --limit 100

# list a given node's children
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.list-nodes \
    --space-id "<spaceId>" --parent-node-id "<nodeId>" --limit 100
```

Preserve the order of `data.nodes[]`. Browsing shows `id`, `title`, `kind`, `url`, `nodes`; locating or writing keeps `spaceId`, `parentId` in hand. Same-name nodes → let the user disambiguate. `nodes` non-empty → it can be expanded further. A "list what's here" ask is answered with the actual titles — every child listed, one per line or in a table, paginating until all are covered; a type-count summary with a few examples is a non-answer for a browse ask, whatever the count (111 included).

### `space.workspace.node-info`

Pass `--node-id`, or a `--url` shaped like `/space/d/{nodeId}`; when both are given, `--node-id` wins. A `/space/s/{spaceId}` link is a space, not a node — use the `library_search` tool or `list-nodes --space-id` instead.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.node-info --node-id "<nodeId>"
```

Read `data.node`:

- Routing and display: `id`, `title`, `kind`, `url`
- Writing, moving, and downstream modules: `spaceId`, `parentId`, `createdBy`, `version`

Failure → say the node was not found or is not accessible.

### `space.permission.collaborators`

A space ID or `/space/s/{spaceId}` link → pass `--space-id`; a node → pass `--node-id`.

```bash
# space-level collaborators
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.permission.collaborators \
    --space-id "<spaceId>"

# node-level collaborators
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.permission.collaborators \
    --node-id "<nodeId>"
```

Read `data.myRole`, `data.createdBy`, and `data.collaborators[].{name,uid,role}`. Show each member's nickname and role; fall back to the UID when the nickname is empty. No members → say this resource has no collaborators yet.

### `manage/search_members.py`

Resolves a person's name into the member id a `<Mention id="...">` tag needs. Run it **before** writing a mention when the id is not already in the read-back content — never invent an id from a nickname.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/manage/search_members.py" "张三"
python3 "${CODEBUDDY_SKILL_DIR}/manage/search_members.py" "张三" --size 50
```

stdout: `KS_SEARCH_MEMBERS\t<JSON>` with `{keyword, truncated, candidates:[{id,name,status?}]}`; `KS_SEARCH_MEMBERS_EMPTY\t<JSON>` when nothing matched. Every `id` returned is directly usable in `<Mention id name>`; entries that cannot be tied to a WorkBuddy uid are already filtered out.

- One candidate → use it. Several (same-name people) → list `name` + `status` and ask the user which one, never pick silently.
- `truncated: true` → narrow the keyword, or raise `--size` (max 200).
- Empty result → tell the user the name was not found and ask for the exact name; do not fall back to a guessed id or a bare `@姓名` capsule.

### `space.permission.set-member-permission`

Sets **one** member's role on a node (`--node-id`) or a space (`--space-id`) — pass exactly one. `--role` is `reader` / `editor` / `admin`; `invalid` removes the member. Same rules as the UI: the role you grant and the member's current role can't be higher than the user's own role.

Resolve the member's `uid` first via `space.permission.collaborators` on the same target or its space. A person who is not on that list can't be looked up by name here — offer an invite link instead (`space.permission.create-invite-link`). Never guess a uid.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.permission.set-member-permission \
    --node-id "<nodeId>" --uid "<uid>" --role editor
```

On success, confirm the member's name and new role (or that they were removed).

Not available here: making a node public, and approving permission requests (the user approves those themselves in the WorkBuddy notifications).

### @-mention confirm (authorize + notify)

The server does **not** authorize or notify anyone when a `<Mention>` is written. Notifying the person is the expected follow-up — an @ is meant to be seen — but **granting access** changes permissions and is hard to take back, so only that step needs the user's say-so. Whether to ask is decided by the script, not by you.

Run this after `doc/submit_doc_edit.py` succeeded and the submitted content added **new** `<Mention>` ids (ids that were not already in the doc). Mentions copied verbatim from read-back are not new — skip them. In review mode (`submit_review_edit.py`) nothing is in the body yet: do not run this flow; tell the user the person is not authorized or notified until the suggestion is accepted, and offer to do it afterwards.

1. **Run the script — omit `--user-confirmed`.** It reads the node's collaborators first and decides in code:
   - everyone written already has access → it only notifies, silently. No question asked: nothing about permissions changed.
   - someone needs new access → it aborts with an error naming how many. Go to step 2. If the collaborators list was truncated, the error says it **cannot confirm** instead of asserting anyone lacks access — treat that the same way: ask.

   "Already has access" is the server's own verdict, not just "listed as a collaborator": a node-wide visibility tier (space / public permission) counts, because that is how most people who can already open the document hold their role. Never decide this yourself from `myRole` — that is *your* role, not the receiver's.

   Either way it does the safe thing: grants `reader` **only** to people with no role yet (so an editor is never downgraded), notifies only people who then have access, and skips the caller.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/manage/mention_confirm.py" \
    --space-id "<spaceId>" --node-id "<nodeId>" --mention-block-id "<blockId>" \
    --receiver-ids '["<mention id 1>","<mention id 2>"]'
```

2. **Only if it asked for confirmation:** one plain-language question covering every person who needs access, e.g. "文档里 @ 了张三、李四，他们目前没有该文档的访问权限。要给他们开通阅读权限并发送 @ 通知吗？" Wait for the answer. No / silence → stop; the capsule stays in the doc, nothing else happens. Yes → re-run the same command with `--user-confirmed`.

`<spaceId>` comes from `space.workspace.node-info`; `<blockId>` is the block holding the new `<Mention>` (omit it and the notice falls back to the doc title). Max 20 ids per run. Do not call `set-member-permission` / `send-mention-notice` by hand for this flow, and run it at most once per confirmed batch (a re-run notifies again).

stdout: one JSON line `{mode, requiresConfirmation, granted, alreadyHadAccess, notified, skippedSelf, failed:[{id, step, error}]}`. `mode` is `notify-only` (nothing about permissions changed) or `grant-and-notify`; `requiresConfirmation` tells you whether confirmation was needed. If collaborators cannot be read, it aborts without granting or notifying.

3. A `failed` entry with `step: "grant"` (e.g. the user lacks admin rights on the node) was **not** notified; tell the user and offer an invite link (`space.permission.create-invite-link`).
4. **Report** per person: authorized + notified / already had access + notified / not notified (why).

### `space.permission.create-invite-link`

Generates an invite link for a node; whoever opens it joins with `--role` (`reader` / `editor`). Valid about 7 days. Requires admin or above. `--reset` first invalidates every invite link already issued for this node — pass it only when the user asks to reset or revoke old links.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.permission.create-invite-link \
    --node-id "<nodeId>" --role reader
```

Give the user `data.url` and say: anyone holding the link can join with this role, so send it only to the intended people; it expires in about 7 days. Don't write the link into documents or pages unless the user asks.

### `manage/get_node_comments.py`

Reads a node's unresolved comments by default; `--discussion-id` scopes to one thread, `--include-resolved` includes resolved comments.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/manage/get_node_comments.py" \
    --node-id "<nodeId>"
```

Read the comment threads, anchors, and `comments[].plainText` from `threads[]` after `KS_DOC_COMMENTS`.

### `space.workspace.add-node-comment`

Posts a plain-text comment on a doc (`kind=doc`) as the user; the doc's participants are notified. Pass exactly one anchor:

- New thread → `--block-id`: the paragraph to comment on, taken from the latest `doc/get_doc_reviews.py` read-back of this doc. Never guess or reuse an id from another doc.
- Reply → `--discussion-id`: a thread id from `manage/get_node_comments.py`.

`--text` is plain text, up to 2000 characters.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.add-node-comment \
    --node-id "<nodeId>" --block-id "<blockId>" --text "Please verify the data here"
```

Reply with `data.url` (jumps to the commented paragraph). Post one comment per request; don't batch-comment many paragraphs unless the user asked for each of them.

### `space.workspace.resolve-node-comment`

Marks a comment thread resolved; calling it again on a resolved thread is harmless. Needs edit permission, or the user started the thread.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.resolve-node-comment \
    --node-id "<nodeId>" --discussion-id "<discussionId>"
```

Resolve only threads the user pointed at, or ones whose request you just completed in this task.

### `space.workspace.move-node`

- Read the source node via `node-info` before moving; also read the target directory's node when one is named.
- Confirm the current location from the source node's `parentId`.

`--node-id` is required; `--target-parent-id` omitted → root of the target space; `--after-node-id` omitted → appends to the end. Target directory in another space → add `--target-space-id`, and make sure `--target-parent-id` names a node in *that* space.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.move-node \
    --node-id "<nodeId>" --target-parent-id "<parentNodeId>" [--target-space-id "<spaceId>"]
```

`data.status` is `success` → done, confirm the new location. `pending` → the move to the other space is still running (the whole subtree goes with it); poll `data.taskId` below before telling the user it landed.

Project spaces and nodes under a system file can't be moved to another space; one node allows only one move at a time. Never show the internal node ID.

### `space.workspace.move-node-progress`

Only for the `pending` case above.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.move-node-progress \
    --task-id "<taskId>"
```

- `pending` / `running` — re-query after ~2s; still unfinished after ~5 minutes → stop polling, say the move is still in progress.
- `success` — the node is in the target space; `data.postCheckWarning` non-empty → say it landed but needs a manual check.
- `failed` — report `data.failReason`.

A `taskId` lives 24 hours; not-found means expired — re-check the location with `node-info` instead of retrying.

### `space.workspace.rename-node`

`--node-id` and a plain-text `--title` are required (the API has no `conflictStrategy` / `overwrite`).

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.rename-node \
    --node-id "<nodeId>" --title "新标题"
```

Any node can be renamed; for a drive file, pass its full file name — the server keeps the node title and the drive file name in sync. Confirm the new title in the reply.

### `space.workspace.recent-nodes`

Lists the current user's recently visited nodes across spaces (newest first). Use when the user wants to continue from "the document I was looking at yesterday / the one I just opened" and names no node — list the top few and let them confirm, rather than asking which one.

`--scope` optional: `all` (default) / `shared-by-me` / `shared-with-me`. Paginate with `--size` (default 20, max 100) + `--num` (0-based page); `data.hasNext` true → call again with `num`+1.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.workspace.recent-nodes --scope all --size 20
```

Read `data.nodes[].{nodeId,spaceId,title,kind,creatorName,accessTime,url}`. Show `title` with the backend-returned `url`; no results → say there is no recent-visit record yet.

### `space.history.list-versions`

Lists the history versions of an online doc (`kind=doc`) or page (`kind=web`) — one API auto-dispatches by node kind. Use for "how many versions has this gone through / who changed yesterday's version". Not for drive files (their history is a separate system).

`--node-id` required; `--current-page` optional (1-based, default 1). Response has `data.totalPages`; page through it when more than one.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.history.list-versions --node-id "<nodeId>" --current-page 1
```

Read `data.items[].{version,createTime,authors,source,revertedFromTime}`. Show the version number, time, and author nickname (from `authors[].nick`, fall back to `authors[].tinyId`); `revertedFromTime` non-zero means that version was produced by restoring an older one. No items → say this node has no version history yet.

### `space.history.get-version`

Reads one version's content for diff or reference. Same node-kind dispatch as list-versions.

`--node-id` required; `--version` optional (doc: required and >0; page: omit or 0 = latest). Response branches by `data.kindType`: `doc` → `data.doc` (snapshot body in `data.doc.payload`); `page` → `data.page` (`files` list + `contentUrl`, fetch `contentUrl + / + file.path` for each file's bytes).

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.history.get-version --node-id "<nodeId>" --version 3
```

Pair with list-versions to resolve the target version number first. Failure → say the version could not be read.

### `space.history.revert-version`

Rolls a doc or page back to a history version, producing a **new** version. This is an overwrite write — never run it blind.

**Gate**: before running, call `space.history.get-version` to read the target version, tell the user which version they are rolling back to (number + time + what it looks like), and wait for explicit confirmation. A revert asked in the same message is NOT confirmation — read back and confirm first, per `../mutation.md`.

`--node-id` required; `--version` required (the target version number from list-versions). The operator identity is taken from the login session; needs write permission on the node.

```bash
python3 "${CODEBUDDY_SKILL_DIR}/space_api.py" space.history.revert-version --node-id "<nodeId>" --version 3
```

On success, read `data.newVersion` and tell the user the rollback produced that new version. Failure → follow `../error_handling.md`.

### `manage/upload_image.py`

Converts a local image or a third-party image URL into an embeddable public link. It creates no library node. `<path>` and `--url` are mutually exclusive; `--file-name` and `--content-type` are optional.

When the user's ask carries "不用建条目 / 不想占地方 / 只要个链接", that is this script's exact contract (public link, no node) — route here, run it, done. It is never a reason to skip the library and hand-encode a base64 data-URI: a data-URI embeds a local copy, not a hosted link, and fails the user's real ask (a URL usable in any web page).

Supported formats: `.png / .jpg / .jpeg / .gif / .webp / .bmp / .svg / .heic / .heif / .tiff`. Never pre-judge a size cap; on `56040` tell the user to compress or resize the image.

```bash
# local image
python3 "${CODEBUDDY_SKILL_DIR}/manage/upload_image.py" ./cover.png

# convert a third-party image to a public link
python3 "${CODEBUDDY_SKILL_DIR}/manage/upload_image.py" \
    --url "https://example.com/foo.png"
```

On success, use `url` from `KS_IMAGE_UPLOAD_OK`; pass `KS_USER_REPLY` through as-is.
