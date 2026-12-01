# Page workbench: HTML + private JS backend

Use this flow when a library Page needs server-side business logic, cross-table processing, or an existing Page already calls `__SMART_PAGE__.workbench`. Simple page CRUD can keep using the existing frontend Database SDK; do not add a backend just to wrap every existing call. Execute `../mutation.md` alongside this flow.

## 1. Files and runtime contract

Keep public and private files physically separate in a fresh task directory:

```text
<tmp_dir>/
  frontend/index.html       # public Page artifacts; optional CSS/JS/assets alongside it
  private/backend.js        # private ESM source
  private/workbench.json    # private Tool descriptions and JSON Schemas
  .baseline/               # immutable edit baseline, never uploaded
```

Only import `frontend/index.html` or a ZIP made **from the contents of `frontend/`**. Never ZIP `<tmp_dir>` or include `private/`, backend source, config, `.baseline/`, credentials, or local paths in public artifacts. Upload `backend.js` and `workbench.json` individually with `upload_page_artifact.py --target backend` into the same transaction's private draft. Never use `library_upload`, `import_html.py`, or the uploader's default frontend target for these files. Commit carries only transaction metadata, never source text.

Business code is one standard JavaScript ESM file with named function exports. No npm install, build, framework registration, `package.json`, or generated SDK is required. This is not a full Node.js server: no Node-only APIs, local imports, npm/remote imports, filesystem, process or environment access. Each invocation is isolated; module variables do not persist between calls, so store durable business data in CSV. Network access goes only through platform proxies: `ctx.db` for linked CSVs and `ctx.http` for public HTTP(S) (§8); global `fetch`, WebSocket and raw sockets are unavailable. Do not put credentials in source or configuration.

`ctx` contains trusted `caller`, `workbench = {pageId, version, workspaceId}`, `requestId`, cancellation `signal`, `db`, `http`, `searchContacts`, `getUsers`, `getCollaborators`, `getChannelMembers`, and backend-only `members` / `roles` storage. `caller` has the platform-supplied shape `{uid, kind, enterpriseId?, agentId?}`; it identifies the actual human or Agent invocation and must not be replaced by Tool arguments. Read the current member on demand with `await ctx.members.getCurrent()`; the result is reused within the invocation. Identity comes from the actual caller; a user ID passed in Tool arguments does not confer permission. Return ordinary JSON-serializable data, not HTTP responses or a hand-built ToolResult. The platform validates Tool input/output against JSON Schema and wraps the result.

In `backend.js`, start independent `ctx.db` / `ctx.http` reads in one `Promise.all`. Do not `await` them one after another. Design the schema and the access together: merge filters into fewer queries, read and write only needed fields, and keep each payload small. Prefer `aggregate` for totals.

Per invocation:

| Limit | When exceeded |
| --- | --- |
| `wb/timeoutMs`: default 10s, max 15s | killed; `INVOCATION_DEADLINE_EXCEEDED` |
| CPU 2s (time waiting on `ctx.db` / `ctx.members` / `ctx.roles` / `ctx.searchContacts` / `ctx.getUsers` / `ctx.getCollaborators` / `ctx.getChannelMembers` / `ctx.http` does not count); JS heap 256 MB | killed; `WORKBENCH_RUNTIME_FAILED` |
| `ctx.db` + `ctx.members` + `ctx.roles` + `ctx.searchContacts` + `ctx.getUsers` + `ctx.getCollaborators` + `ctx.getChannelMembers` + `ctx.http`: 64 calls | throw; message contains `CALL_LIMIT_EXCEEDED` |
| those calls: 4 in flight, the rest queue | no error |
| `ctx.db` request and response each 1 MiB; `query` ≤ 200 rows per page | `DataAccessError` |
| `ctx.http` body each 1 MiB; URL + request headers 16 KiB; response headers 64 KiB; ≤ 5 redirects | `HttpAccessError` |
| Tool input and return value each 1 MiB, and must match `inputSchema` / `outputSchema` | call fails |
| one UTF-8 `backend.js`, ≤ 10 MiB | upload fails |

## 2. CSV operations

Before creating schemas, apply `../database/data-modeling.md`. Model each independently managed business entity as its own CSV/database, but do not add an ID column merely because a table exists. When tables relate, use returned backend `record_id` values in reference fields and a junction table for many-to-many relationships. Never put different entities into one sparse schema and rely on a `type` field to decide which columns apply. A discriminator remains valid only for variants of the same entity that share the same core fields.

Create/read schemas and records using `../database/entry.md`; preserve field meanings, units, enum values and exact field names. Use the real returned `databaseId`, never fabricate it. Link **every** referenced CSV to the Page with `page_database_relation.py` (commands in `entry.md` → Relation). Tree placement alone is not a link or data authorization. Keep one constant per table in `backend.js` and perform joins by returned record IDs, or by explicit business IDs only when import/external mapping requires them; do not duplicate parent attributes into child rows as a substitute for a join.

Backend `ctx.db` reuses these existing Database SDK parameter and result shapes:

| Method | Parameters | Result |
| --- | --- | --- |
| `getSchema` | `{databaseId}` | `{id, title, properties}` |
| `getRecord` | `{databaseId, recordId, fields?}` | `{result}` |
| `query` | `{databaseId, filter?, sorts?, fields?, startCursor?, pageSize?}` | `{results, nextCursor, hasMore}` |
| `aggregate` | `{databaseId, aggregates}` | `{results}` |
| `addRecord` | `{databaseId, properties}` | `{id}` |
| `updateRecord` | `{databaseId, recordId, properties}` | `{id}` |
| `deleteRecord` | `{databaseId, recordId}` | `{}` |

See `database-sdk-contract.md` for PropertyValue, filters, sorting, pagination and aggregate shapes; backend supports only the seven methods above, not upload/attachment/subscription methods. Once a Page has a backend, its frontend must use `workbench.callTool` for these seven data operations; direct Database SDK calls are rejected. When adding a backend to an existing Page, migrate those frontend calls as well. Ordinary Pages without a backend keep the existing Database SDK flow.

Backend CSV access follows the Page's collaboration/publishing rules and requires an existing Page–CSV link; the workbench adapter does not add a separate caller CSV permission check. Business code must still enforce roles and row/field scope. Do not supply `pageId`, caller IDs, tickets or permission overrides in `ctx.db` arguments; the platform supplies them. For a fixed business data source, keep its real ID in backend source; do not expose arbitrary source selection unless the product needs it.

Read-only Tools reject CSV, member and role writes. UI and Agent calls use the same business/data authorization; Tool visibility still applies. Declare annotations truthfully; do not mark a write as read-only. One invocation permits at most 64 proxy requests and 4 in flight, shared by `db`, `members`, `roles`, `searchContacts`, `getUsers`, `getCollaborators`, `getChannelMembers` and `http`; data request and response are each capped at 1 MiB and use the invocation deadline. Existing Page/CSV rate limits still apply. A query returns one page (max 200 rows): follow `hasMore` / `nextCursor`, use `aggregate` for statistics, and never silently treat partial results as the full dataset. Cross-table logic is ordinary JS, not a transaction across tables; avoid automatic retries of writes.

## 2.1 Enterprise contact search

Use the platform contact API when a Workbench needs to find people in the current caller's enterprise. This is a read-only person search API; it does not provide departments, pagination, or a platform-owned picker UI. The Workbench owns the search and selection UI, while the backend business Tool owns the authorization decision.

Expose contact search only through a business Tool that checks the Workbench role before calling `ctx.searchContacts`:

```js
// private/backend.js
export async function search_people(input, ctx) {
  const member = await ctx.members.getCurrent();
  if (!member?.roles.includes('admin')) {
    return {code: 'PERMISSION_DENIED'};
  }
  return ctx.searchContacts({
    keyword: input.keyword,
    limit: input.limit,
  });
}
```

Do not call `searchContacts` from the frontend bridge and do not expose a standalone contacts endpoint. This keeps the business-role check in the same Tool path as the rest of the Workbench logic. Anonymous callers cannot use this API.

`keyword` is required after trimming. `limit` is optional, defaults to 20, and is clamped to 1–50. The result is `{users, truncated}`. Each user has a contacts-directory `userId` and `name`, and may also have `aliasId`, `avatar`, and `wbUid`:

```json
{
  "users": [{
    "userId": "contacts-user-id",
    "name": "张三",
    "aliasId": "zhangsan",
    "avatar": "https://...",
    "wbUid": "workbuddy-uid"
  }],
  "truncated": false
}
```

`userId` identifies the person in the enterprise contacts directory; it is not a WorkBuddy UID. Use the returned `wbUid` when the Workbench needs to address that person's WorkBuddy identity. `wbUid` is optional: its absence means no existing WorkBuddy mapping was returned, not that the search failed. The platform derives the enterprise and caller identity from the authenticated WorkBuddy session, so business code must not pass `enterpriseId`, caller UID, headers, cookies, or an endpoint URL. Do not add a `pickMembers` call or a fixed picker dependency just to implement a custom Workbench UI.

## 2.2 Identity and collaborators

Backend business Tools can use three platform identity helpers. They are for displaying trusted identity data, not for granting access:

~~~js
export async function member_directory(input, ctx) {
  const {users} = await ctx.getUsers({uids: input.uids});
  const collaborators = await ctx.getCollaborators();
  return {users, collaborators: collaborators.collaborators};
}
~~~

- `ctx.getUsers({uids})` accepts 1–100 non-empty WorkBuddy UIDs and returns `{users: [{uid, name?, avatar?}]}`. Unknown UIDs are omitted. The platform limits the result to the caller's current enterprise identity; do not pass an enterprise ID, credentials or a guessed endpoint. `avatar` carries the platform value as-is — usually a presigned COS URL, but a bucket-relative path such as `/avatar/x.jpg` when the avatar bucket is unconfigured — so render it without assuming an absolute URL.
- `ctx.getCollaborators()` accepts no arguments and returns the current Page's permitted collaborators and roles: `{role, createdBy?, total, truncated?, collaborators}`. Each collaborator may include `{type, uid, role, name, avatar}`; `type` distinguishes human, channel and Agent subjects. It does not return an arbitrary enterprise directory or collaborators from another Page.
- `ctx.getChannelMembers({channelId, cursor?, limit?})` pages the human members of one channel collaborator and returns `{channelId, role, members: [{uid, name?, avatar?}], nextCursor?}`. Pass the `uid` of a `getCollaborators` entry whose `type` is `group_permission` or `imchat.channel`; any other channel is rejected with `DataAccessError`. `role` is that channel's role on the current Page. `limit` is 1–100 (default 100); members from another enterprise or not found are omitted, so a page can be shorter than `limit` — stop only when `nextCursor` is empty. Each page costs one proxy call, so expand a channel only when the UI actually needs its members.

All three helpers require a signed-in invocation and share the proxy-call budget. They return display information only; they do not grant a Workbench role, CSV permission, Page edit permission or source access. A Tool that exposes collaborator lists or uses them for member administration must first check its business role (for example, admin) and should return only the fields needed by the UI. Keep identity and collaborator lookup behind business Tools rather than exposing unrestricted forwarding. Use getUsers when the business already has known UIDs; use getCollaborators when the business needs the current Page collaborator list; use getChannelMembers to expand a channel in that list. None of these helpers is a replacement for ctx.members role checks.

## 3. Minimal backend and frontend

Replace `DATABASE_ID_FROM_TOOL_OUTPUT` with the actual linked CSV ID:

```js
// private/backend.js
const DATABASE_ID = "DATABASE_ID_FROM_TOOL_OUTPUT";

export async function list_records(input, ctx) {
  return ctx.db.query({
    databaseId: DATABASE_ID,
    pageSize: 50,
    startCursor: input.startCursor,
  });
}
```

```json
{
  "schemaVersion": "wb.manifest/1",
  "name": "records-workbench",
  "tools": [{
    "name": "list_records",
    "description": "分页读取工作台关联表格的记录",
    "inputSchema": {
      "type": "object",
      "properties": {"startCursor": {"type": "string"}},
      "additionalProperties": false
    },
    "outputSchema": {"type": "object"},
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "idempotentHint": true
    },
    "_meta": {"wb/visibility": ["ui", "agent"], "wb/timeoutMs": 10000}
  }]
}
```

Write that JSON to `private/workbench.json`. Declare 1–64 Tools with unique names matching `^[a-z][a-z0-9_]{0,63}$` and their ESM exports. `inputSchema` is required; `outputSchema` is optional. Each schema must declare top-level `type: "object"`, be at most 16 KiB, and use only local `#` references. No `bindings`, bundle, source URL or source hash is needed: the platform computes source metadata. Add further business Tools with accurate schemas/annotations, not a generic arbitrary-code or arbitrary-method executor.

### Tool design recommendations

- Make each Tool represent one business intent, such as `list_projects`, `approve_expense` or `search_people`; do not expose a generic SQL runner, arbitrary method dispatcher or source selector.
- Use stable `snake_case` names and keep them independent from editable UI labels. Keep schemas small: use `required`, `additionalProperties: false`, explicit enums and local `$defs/$ref` for repeated objects. The 16 KiB schema limit is a platform contract, not a target to fill.
- Return only the fields the page or caller needs. Paginate list results, cap page sizes, use `aggregate` for totals, and never return a raw CSV or private member table merely because a Tool is read-only.
- Treat `annotations` as truthful behavior hints (`readOnlyHint`, `idempotentHint`, `destructiveHint`), not as authorization. Put platform execution and visibility controls in `_meta`; use `wb/allowAnonymous` only for an explicitly public, minimal, non-sensitive published read.
- Keep caller identity, enterprise IDs, roles, cookies and credentials out of Tool arguments. Derive them from `ctx` and recheck business roles in every protected Tool.
- The runtime is synchronous. It has no background job submission, queue or polling API; one invocation has a default 10-second deadline, a 15-second maximum, a 2-second CPU budget, a 1 MiB input/return limit and the shared proxy-call budget above. Split long tasks into several user-visible Tools, use pagination or staged writes, and do not promise eventual completion. Run independent reads with `Promise.all`, but never blindly retry a write whose outcome is uncertain.

The host injects `window.__SMART_PAGE__.workbench`; HTML neither imports an npm package nor supplies a Page ID or credential. `await window.__SMART_PAGE__.workbench.getContext()` returns `{caller, member}` for the current invocation. Anonymous access has an empty caller UID and `member: null`; an authenticated caller can still have `member: null` or an empty `roles` array when no business assignment exists. This context contains only the current caller, not the Page collaborator list; use an authenticated business Tool with `ctx.getCollaborators()` when the UI needs that list.

A minimal paging call:

```html
<button id="load">加载记录</button><pre id="records"></pre><p id="status"></p>
<script>
  let cursor;
  const button = document.getElementById('load');
  button.onclick = async () => {
    button.disabled = true;
    try {
      const wb = window.__SMART_PAGE__ && window.__SMART_PAGE__.workbench;
      if (!wb) throw new Error('当前环境未接入工作台，请在资料库中打开');
      const result = await wb.callTool('list_records', cursor ? {startCursor: cursor} : {});
      if (result.isError) throw new Error('记录加载失败，请检查工作台和表格权限');
      const data = result.structuredContent;
      if (!data || !Array.isArray(data.results)) throw new Error('返回数据格式不符合预期');
      document.getElementById('records').textContent = JSON.stringify(data.results, null, 2);
      cursor = data.hasMore ? data.nextCursor : undefined;
      button.textContent = cursor ? '下一页' : '重新加载';
      document.getElementById('status').textContent = cursor ? '当前仅显示一页' : '已到末页';
    } catch (error) {
      document.getElementById('status').textContent = error.message;
    } finally { button.disabled = false; }
  };
</script>
```

`callTool` resolves a ToolResult (`isError`, `content`, optional `structuredContent`), not the business object directly. Check `isError` before reading `structuredContent`; transport/auth failures can also reject. Do not fabricate data in a catch block. The example illustrates the interface; generate the actual page layout and interactions for the user's task.

## 4. Create and save

For CSV-backed workbenches, fetch the real CSV schema and run the frontend Database SDK check in workbench mode:

```bash
python3 "${CODEBUDDY_SKILL_DIR}/page/lint_database_sdk_usage.py" \
  --schema-file "<real_csv_schema.json>" --html "<tmp_dir>/frontend/index.html" --workbench
```

Workbench mode rejects direct frontend calls to the seven CSV operations and checks for mock-data fallbacks. It does not validate backend `ctx.db` usage: check backend fields against the real schema, pagination and aggregate scope separately. Use this mode for the Database SDK check during import and later edits. Workbenches without CSV skip this CSV-specific check.

1. Resolve target space and existing/new CSVs with the existing library flows. Read the real schema, then generate the frontend, backend and manifest in the separated directories above.
2. Apply the existing image-hosting and Page quality checks to the public frontend. Check JS syntax without executing/importing backend source locally and parse the JSON configuration. Saving validates metadata, not successful business execution.
3. Import **only the frontend** via `import-flow.md`, passing `--databases` for the actual CSVs. Keep its returned `node_block_id` and URL. This import is an intermediate step: defer preview/final `KS_USER_REPLY` forwarding until the backend commit succeeds. Initial import and backend attachment are two operations, not an atomic creation.
4. Open a transaction on the returned Page, upload both private files, then commit (no frontend upload is needed if the imported HTML is unchanged):

```bash
python3 "${CODEBUDDY_SKILL_DIR}/page/create_page_transaction.py" --node-id "<page_node_id>"
python3 "${CODEBUDDY_SKILL_DIR}/page/upload_page_artifact.py" \
  --transaction-id "<transactionId>" --target backend \
  --path "backend.js" --file "<tmp_dir>/private/backend.js"
python3 "${CODEBUDDY_SKILL_DIR}/page/upload_page_artifact.py" \
  --transaction-id "<transactionId>" --target backend \
  --path "workbench.json" --file "<tmp_dir>/private/workbench.json"
python3 "${CODEBUDDY_SKILL_DIR}/page/commit_page_transaction.py" \
  --transaction-id "<transactionId>" --message "保存工作台后端" \
  --cleanup-dir "<tmp_dir>"
```

The uploader accepts only `backend.js` and `workbench.json` (manifest up to 256 KiB). It handles content hashes and signed upload headers internally. Require `KS_PAGE_UPLOAD` receipts for **both** files in the same transaction before commit; an upload failure is not a completed backend.

5. Confirm the commit succeeded and CSV relations exist before delivering the workbench. Open the editing URL using the host preview capability when available. Forward the **commit** receipt, not the earlier import receipt; report runtime verification separately. If private upload or commit fails, say that the Page exists but its backend was not saved, keep the returned Page link, and continue recovery on that Page—do not create a duplicate, publish it, or call the whole workbench ready. A version conflict requires a new transaction and private uploads to that new transaction; never reuse its old ID/baseline or upload URL.

## 5. Continue editing

Use `edit-flow.md`'s transaction, minimal-diff, image checks and changed-frontend upload steps. Before editing an existing backend, read its current private files **against that same transaction baseline**:

```bash
python3 "${CODEBUDDY_SKILL_DIR}/page/create_page_transaction.py" --node-id "<page_node_id>"
python3 "${CODEBUDDY_SKILL_DIR}/page/get_workbench_sources.py" \
  --node-id "<page_node_id>" --base-version "<baseVersion>" --out-dir "<tmp_dir>/private"
```

The helper checks `sources.version == baseVersion` before writing either file and prints only a `KS_WORKBENCH_SOURCES` receipt, never source text. On mismatch, discard the entire temporary directory/baseline, open a **new transaction**, re-download the frontend files and re-read the private sources; never edit or submit the stale copy. Subsequent commit conflicts use the same restart and three-conflict stop rule as `edit-flow.md`. Other failures are not evidence that the Page has no backend; stop and report the actual failure. For an explicitly new backend on a known plain HTML Page, create the two files instead of reading nonexistent sources.

Copy the fetched private files to `.baseline/private/` before modification. Preserve all unrelated exports, schemas and configuration. Upload only changed public files from `frontend/`. When either backend source or manifest changes, upload **both** private files to the current transaction with `--target backend`, using the unchanged counterpart from this verified baseline. Then use the ordinary commit command. A backend-only change needs no frontend upload. An HTML-only change uploads **no backend files** and inherits the existing backend; do not upload an empty backend or replace it with a stub.

Before changing CSV links, compare the union of frontend and backend references. Never unlink a CSV merely because its ID disappeared from HTML; it may still be used in backend source. If all references cannot be determined, keep the link until the user confirms removal. Relation changes are separate API operations, not part of the version commit; recheck them before runtime verification and final delivery.

## 6. Availability, collaboration and publishing

The server feature is default-off and the host must include the workbench bridge. If disabled or unavailable, report the limitation; do not silently replace server logic with browser code or expose private sources to make it run.

Collaborative UI uses the latest Page version. Agent Tool calls use published by default and can select latest to test edits; discovery, commands and verification are in `workbench-call-flow.md`. Latest calls require collaboration read access; published calls follow Page publishing visibility without requiring collaboration access. Mode does not grant source maintenance or business permissions. UI and Agent can call write Tools, subject to Tool visibility, ReadOnlyHint, business authorization and the existing Page/CSV access rules.

Publishing still uses `publish_page.py`, only after the whole save succeeded and within the user's publishing authorization. Published UI uses the published Page version. Tools require WB login by default; an authentication-required response is handled by the host's existing login flow, preserving the return URL. Business denial for a logged-in caller must show no permission, not start another login. Do not fabricate login URLs or send WB credentials into HTML.

For a user-requested public read, explicitly opt in on that Tool in `workbench.json`:

```json
{
  "annotations": {"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true},
  "_meta": {"wb/visibility": ["ui", "agent"], "wb/allowAnonymous": true}
}
```

This fragment augments a complete Tool definition. Omission/false keeps login required; anonymous + writable/destructive declarations are rejected on save. The flag only opens published UI calls: collaboration and Agent calls still require their existing identities, and Page publishing restrictions (including organization-only access) remain in force. Do not add the flag to every read Tool: explicitly select public rows and fields in backend code, including aggregate scope, and never return a raw private table just because the Tool is read-only. Keep sensitive/member-management Tools authenticated.

Anonymous calls have `ctx.caller.uid === ""`; `await ctx.members.getCurrent()` and frontend `(await workbench.getContext()).member` are `null`. They never borrow the creator's identity. Anonymous Tool discovery exposes only opted-in UI Tools. CSV/member/role writes and member/role listings are unavailable anonymously. External HTTP reads still use `ctx.http`: the business code must ensure those calls have no write side effects (a POST may be a query); the platform does not infer external permissions from HTTP methods. Do not query a personal CSV profile with an empty UID or assume an empty role set means missing login.

Prefer separate public-read and authenticated Tools. If a public Tool needs identity for a particular request, return `{code: "AUTH_REQUIRED"}` before reading private data; this reserved top-level result requests host login only for an anonymous caller. For a logged-in caller it becomes permission denied. Business role denials should use the Tool's normal error result, not `AUTH_REQUIRED`. Backend exceptions do not automatically trigger login.

After an authorized publish, verify in a signed-out browser: public reads succeed, protected Tools request login, and no writes or private fields are exposed. Then verify that a signed-in user without the required business role sees a denial without a login loop. Authenticated Agent smoke calls do not prove anonymous browser access.


## 7. Business roles and member management

Page authorship and workbench membership are independent. Page Owner may maintain backend source but receives no automatic business role. The platform stores role definitions and Human/Agent role assignments; backend JavaScript defines their meaning and decides who can read or change them. There is no permission DSL or built-in business administrator.

Use trusted `ctx.caller` and `await ctx.members.getCurrent()`. A member is `{subject: {kind, id, enterpriseId?}, roles}`. There are no member attributes or revision fields; keep business profiles and registration data in a business CSV if needed. A verified Agent ID selects that Agent's own assignment rather than its delegating user's roles. Never accept the current caller's identity or roles from Tool arguments.

Member storage is available only inside the backend:

| Method | Input | Result |
| --- | --- | --- |
| `ctx.members.getCurrent()` | none | current member; signed-in callers without assignments have empty roles; anonymous callers get `null` |
| `ctx.members.list()` | `{offset?, limit?}`; limit at most 200 | `{members, hasMore}` |
| `ctx.members.save(member)` | `{subject, roles}` | saved member; atomically replaces the complete role set |
| `ctx.roles.list()` | none | array of `{id, name}` |
| `ctx.roles.save(role)` | `{id, name}` | created or updated role |
| `ctx.roles.delete(id)` | role ID string | `{}`; deletes the role and all its assignments atomically |

Keep role identity and display text separate: `{id: "project_admin", name: "项目管理员"}`. Generate a stable `id` matching `^[a-z][a-z0-9_]{0,63}$`; `name` is the editable display label. Keep the same `id` when renaming, and use IDs in member assignments and backend checks. Do not derive an existing role's ID again from its new name.

For generated member-management forms, use role IDs as option values and role names as labels; support multiple selected roles. Pass the target member's complete `subject`, including `enterpriseId` when present, and the full selected role set to a business Tool. The backend must independently authorize the caller and the target assignment. Check ToolResult `isError` before showing success, then reload the member list and business context. Empty roles mean no business authorization, not a missing WB login. Profile fields such as name and department belong in the business CSV, not the member payload.

The invocation supplies the Page scope and actor; do not pass Page IDs or credentials to these storage methods. Create role definitions before assigning their IDs. Member lists are paginated: follow `hasMore` and advance offset by the number returned, never treat the first page as the full membership. Each member's complete roles stay together within a page. Saving replaces all roles for that member, so read the latest membership and preserve unrelated roles when changing one assignment. Concurrent saves use the last completed value, with no client revision check. To revoke all roles, save `roles: []`; the member disappears from the assignment list, not from WB. Use a separate business table if users with no roles must remain in a roster.

Read-only Tools cannot write. Member and role calls share the data-proxy budget and deadline. `getCurrent()` pins the caller's role set; later storage callbacks reject if its current roles differ. Deleting a role also removes it from its members. Updating the caller's own roles should be the final storage action, followed by a new Tool invocation. Updating another member does not invalidate the current caller. This checks the current set, not change history: revoking and then restoring the same set makes it match again. Separate storage method calls are not an atomic transaction.

```js
export async function get_app_context(input, ctx) {
  const member = await ctx.members.getCurrent();
  return {
    member,
    canManageMembers: member?.roles.includes("admin") ?? false,
  };
}
```

This example's `admin` rule is business code, not a platform role. Frontend/Agent call ordinary business Tools, and the frontend uses returned capabilities to show controls. Every management Tool must independently check its caller and which target identities/roles that caller may manage before reading member lists or saving records. Do not expose unrestricted storage forwarding. Apply business scope to CSV queries, aggregation, mutations and returned fields as well; roles do not grant Page/source-code permissions. Direct frontend CSV calls remain blocked for a Page with a backend; access to the underlying CSV through other authorized entry points is governed by its own existing rules.

For first-time setup, explicitly configure the intended initializer and initial administrator from confirmed identities, including enterprise identity where applicable. The initialization Tool must verify that caller and create the required role and intended assignment. Inspect a partially completed setup before resuming; never blindly overwrite existing grants. Disable the initialization entry after setup, or guard it with a durable business-owned setup marker. Never assign admin to the first visitor, infer it from Page Owner, or reinitialize because no admins remain. Confirm the intended subjects/roles before executing a grant only if the user has not already authorized that exact assignment; never grant privileges to work around a failed Tool.

Database failures are errors, not empty membership. Assignments belong to the Page and follow it across spaces; current Page access and trusted identity are still checked. Code publish/rollback does not restore assignments or undo completed writes. Manage assignments through business Tools, not platform SQL.

## 8. External HTTP: `ctx.http`

Backend Tools reach text/JSON APIs on public hosts through `ctx.http.request(options)`:

```js
export async function github_org(input, ctx) {
  const response = await ctx.http.request({
    method: 'GET',
    url: `https://api.github.com/orgs/${encodeURIComponent(input.org)}`,
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'workbench-example' },
  });
  if (response.status !== 200) {
    return { found: false, upstreamStatus: response.status };
  }
  const org = JSON.parse(response.body);
  return { found: true, name: org.name ?? org.login, publicRepos: org.public_repos ?? 0 };
}
```

`method` is uppercase `GET` `HEAD` `POST` `PUT` `PATCH` `DELETE`; `url` is an absolute `http://`/`https://` address on port 80 or 443; optional `headers` is an object, key/value array or `Headers`; optional `body` is a string, so stringify JSON yourself and set `content-type`. Authentication is yours to supply: the platform forwards the headers you set and adds none, so pass `Authorization` or `user-agent` when the API expects them, under the §1 credential rule. Size caps are in §1.

The result is `{status, headers, body}`: `status` is the upstream status, so branch on it in business code; `headers` keys are lowercase with repeated values joined by `, `; `body` is UTF-8 text that the caller parses. Private addresses are rejected. Redirects are followed and each destination is rechecked, dropping `Authorization`/`Cookie` across hosts and turning 301/302/303 POSTs into body-less GETs.

All requests in one invocation share that Tool's `wb/timeoutMs`. Size it for upstream latency and write your own idempotent retry when a flow needs one.

`ctx.http.request` throws `HttpAccessError` for invalid arguments, rejected destinations, connection/TLS failures, timeouts, redirect or size limits, and exhausted quota. Proxy failures include the gateway status and fixed error code when available; an uncaught throw becomes a failed ToolResult with `code: "HTTP_ACCESS_FAILED"`. Keep a secondary call, such as a webhook after a CSV write, in its own try/catch and report its outcome as a separate field like `notified`, so a completed CSV write still returns a successful result.
