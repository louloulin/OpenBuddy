# Page Edit Flow

Edit flow for an already-hosted Page (imported into or published on the WorkBuddy Page platform): pull the artifact through the Page Agent transaction protocol, modify the downloaded files, upload only the changed files, and commit a new version.

> This flow also executes `../mutation.md` alongside it.

## 1. Trigger conditions

Use this flow when the user asks to modify a page already hosted on the Page platform, and gives any of the following:

- a `nodeId`, a `/space/d/<nodeId>` link, or a Page node ID already resolved by an upstream module
- an upstream `node-info` call that returned `kind=web` or `kind=page`
- a request to "edit the page based on comments / handle the page's comments," with the Page `nodeId` and optionally a `discussionId`
- a user reporting a problem with a hosted page (broken / messed up on mobile / data missing / white screen / too slow) → diagnose first via §6.6, then edit

### 1.1 Routing by intent

- Page link + change content / read content / locate text / edit copy → this flow
- Database link + change data → edit the database (record/field); the linked page reflects it on its next load
- Edit based on comments → pull comments with `manage/get_node_comments.py` first, then edit the HTML through this flow
- Fault fix → diagnose first via §6.6, then the standard edit flow (§5)
- Workbench edits → also read `workbench-flow.md` §5 for backend changes and CSV relations. Pure HTML edits inherit the backend without reading or uploading private source; backend-only edits need no frontend upload.

### 1.2 Minimal context and loop budget

Treat an ordinary hosted-page edit as a bounded change, not a 0-1 generation task:

- **Minimum reading set**: this flow + `../mutation.md`. Add `sdk-templates.md` only when the change touches ordinary frontend database CRUD; read `database-sdk-contract.md` only for capabilities the templates do not cover. Read `image-hosting.md` only when the user explicitly asks to add/replace an image or the structured preflight reports `HEDIT003/004/005`. Do not load `page-quality-check.md`, beautify guidance, or unrelated Page branches for an ordinary edit.
- **Client-side CRUD persistence migration**: when business rows currently come from client-side state, storage, or embedded data, use `sdk-templates.md` Case 5. Identify the operations the page actually supports and the complete field map first, then replace every affected persistence boundary as one coherent change; never discover the state machine through a chain of single-function patches.
- **Edit strategy**: inspect the selected artifact once, use targeted search for later location, and default to one consolidated editing pass per file. Do not pre-allocate extra rounds. Make another edit only when the diff, lint, or runtime evidence identifies a concrete remaining defect; independent user-requested changes may still be applied together without being treated as failures.
- **Failure circuit breaker**: verify once with the baseline diff plus targeted searches/snippets; a passing check proceeds immediately. Do not re-read the whole artifact merely to confirm a local change. If the same root problem survives two consecutive evidence-driven repairs, abandon that patch strategy and rebuild one complete change from the untouched baseline; ask the user only if the rebuilt approach is still blocked. A confirmed quality-rule false positive follows its documented `--ack` exit, while a hard data-integrity or scope failure never gets waived.
- **Scope budget**: unless the user explicitly asks, do not make visual, interaction, or compatibility changes unrelated to the target, repair unrelated warnings, invoke unrelated tools, mutate unrelated local files, or create extra deliverables. Preserve the page's existing layout and responsive behavior without regression. Only the requested page artifact, its round-local baseline, and required database operations belong to this task.
- **Quality-gate boundary**: ordinary edits and persistence migrations do not run the 0-1 `page-quality-check.md` gate. Only the explicit fault-fix branch in §6.6 runs symptom-matched diagnostics; it may fix only findings connected to the reported symptom.

## 2. Protocol-to-implementation mapping

- Control flow: `prepare_page_edit.py` opens the transaction, selects and downloads only the declared artifacts, and creates their untouched `.baseline/` copies in one command. After editing, run `finalize_page_edit.py --check-only` once to get bounded diff hunks and mechanical lint evidence for the semantic two-way review; then call the same script without `--check-only` to recheck, upload only the declared changed files, commit, and clean the work directory. `create_page_transaction.py`, `upload_page_artifact.py`, and `commit_page_transaction.py` remain low-level recovery/debug entries; do not call them separately on the normal path
- CDN artifact URLs are public directory prefixes — GET `url + path` is allowed. Never print or curl a COS **presigned** `uploadUrl` / signed query string
- Lazy-copy: only changed files are uploaded; the backend's `commit` fills in unchanged files based on `baseVersion`
- No protocol-level `confirm` step: the protocol flow is `create → GET selected CDN files → upload → commit`; the user-facing publish-state confirmation is in §5.1

## 3. Call sequence

```bash
# 1. Open the transaction, download only this round's target artifacts, and create .baseline/.
#    Omit --path only when the package has one HTML or a root index.html.
python3 "${CODEBUDDY_SKILL_DIR}/page/prepare_page_edit.py" \
  --node-id "<page_node_id>" [--path "about.html"] [--path "app.js"]

# 2. Edit the returned work_dir files once, then get bounded diff/lint evidence.
python3 "${CODEBUDDY_SKILL_DIR}/page/finalize_page_edit.py" \
  --check-only --work-dir "<work_dir>" --path "about.html" [--path "app.js"] \
  [--trusted-image-url "<exact_upload_result_url>"]

# 3. After the §5.2 semantic review and any conditional §5.3 verification, recheck,
#    upload declared files, commit, and clean up. Database schemas are fetched internally
#    only when database-sensitive package source changed.
python3 "${CODEBUDDY_SKILL_DIR}/page/finalize_page_edit.py" \
  --work-dir "<work_dir>" --path "about.html" \
  [--path "app.js"] \
  [--trusted-image-url "<exact_upload_result_url>"] \
  --pnid "<data_page_node_id>" --message "更新页面"
```

## 5. Standard edit flow

- Stage 1 — Agent action: call `prepare_page_edit.py` with the target path(s) when known — decision: record `transactionId`, `baseVersion`, `work_dir`, and selected `paths` from `KS_PAGE_EDIT_PREPARED`. The script downloads each selected artifact once, writes the authoritative copy under `.baseline/`, and copies it to the working path. Omit `--path` only for a single-HTML package or root `index.html`; an ambiguous multi-page package fails with its HTML candidates instead of downloading everything. Do not call `create_page_transaction.py` or `download_page_artifacts.py` separately
- Stage 2 — Agent action: inspect the selected working artifact(s) once and confirm they are the minimum set needed this round. If inspection proves that another CSS/JS artifact must change, abandon this transaction and rerun Stage 1 with the complete path set; never graft a file from another transaction into this baseline
- Stage 3 — Agent action: analyze and modify the working copy using §1.2's consolidated-edit strategy — decision: only touch files relevant to the user's need; leave unmodified files as-is; locate the target element and record this round's `pnid` per "HTML element location and pnid recording rules," leaving it empty if none is found. A client-side CRUD persistence migration uses `sdk-templates.md` Case 5 and replaces all affected read/write boundaries together
- Stage 3.5 — Agent action: when the user explicitly requested an image, run `image-hosting.md` before preflight, use each exact `KS_IMAGE_UPLOAD_OK json.url` in the artifact, and retain those URLs. Otherwise do not manually scan or load image guidance: Stage 3.6 reports any newly introduced static HTML/CSS/direct-JS image reference as `HEDIT003/004/005`; only then enter image hosting and rerun preflight. Unchanged historical references are outside this task
- Stage 3.6 — Agent action: call `finalize_page_edit.py --check-only` with every changed artifact and every trusted image URL, then perform the §5.2 two-way semantic review over its bounded `diffs` (checkpoint 3). Mechanical no-op/conflict/image checks and package-level Database SDK checks run inside this command. If the semantic review fails, repair once and rerun preflight; **never** commit a transaction carrying out-of-scope changes or leftover context content
- Stage 3.7 — Agent action: when this round's change touches the page's record-write path (form submit → `__SMART_PAGE__.database` writes), run the §5.3 write-read-back verification (checkpoint 4) — decision: a failed assertion blocks upload; never commit a write path that lands in the wrong field or with values the table views can't render
- Stage 4 — Agent action: after preflight and any required §5.3 verification pass, call `finalize_page_edit.py` without `--check-only`, repeating the same `--path` and `--trusted-image-url` values — decision: the path list is the explicit artifact allowlist and every path's `.baseline/` hash must still match the transaction manifest written by Stage 1. A write fails closed when that manifest, its `transactionId`, or a requested path is missing; `--transaction-id`, when supplied, can only assert the same manifest transaction and never replace it. It recomputes the package-level SDK fingerprint: a copy/style-only edit does not fetch schemas; a change to database-sensitive package source fetches every referenced schema and validates the combined HTML/JS package by databaseId. Changed SDK calls or `databaseId`s make every final validation failure blocking; for other nearby script changes, only failures introduced since the baseline block the edit, so existing unrelated debt does not expand scope. `--schema-file`, repeated `--database-schema <id>=<path>`, and `--strict-database` remain offline/debug overrides; manifestless recovery uses the documented low-level upload/commit entries instead of the finalizer. The script then uploads only the allowlisted files, commits, and removes `work_dir` after success or a `19901` conflict. Generate a Chinese `message` of 50 characters or fewer and include `--pnid` only when available. `KS_PAGE_EDIT_FINALIZED` is the single machine summary; forward its `KS_USER_REPLY`. Do not separately call upload/commit or start a cleanup turn

### 5.1 Publish-state awareness: ask whether to sync the change to the published state (need)

Committing a new version only updates the **online editing version**. After a successful commit, if the page is published, ask the user whether to sync the change to the published state — never silently leave the published state on stale content.

- Step a — published = `node-info` returning a non-empty `publishUrl` or a publish flag
- Step b — if published → **ask the user**: {{这个页面已经发布过了，要不要把这次修改也同步更新到发布版本？}}
- Step c — user confirms → trigger the published-state update (re-publish / sync to the version behind the publishUrl); user declines → only the online version updates
- Step d — not published → don't ask; reply with the online-version link

Skip the ask when this round made no actual content change, or the user has already said to just update the draft/online version. The exact publish-sync endpoint follows the platform's publish capability; `commit` only produces a new online version.

### 5.1.5 Retrofitted controls keep their original interaction pattern

When retrofitting an existing control (single-select → multi-select, adding a filter or sorting), keep the control's original interaction form — never swap in a different component type on your own initiative. For a multi-select need, default to a dropdown panel + checkbox list or a native `<input type="checkbox">` group, never `<select multiple>`. Filter/sort controls follow the dropdown, tag, or button-group pattern the original page already used. If the user explicitly asks for a specific interaction form, follow that instead.

### 5.2 Two-way diff self-check on the change scope (checkpoint 3 · hard gate)

Before uploading, use Stage 3.6's `KS_PAGE_EDIT_READY.diffs`: each declared text artifact contains at most 80 unified-diff lines and each line is capped, so the review does not push a complete large artifact back into model context. `changes` carries total added/deleted line counts; `diffs[rel].truncated=true` means the bounded evidence is insufficient for semantic approval — use targeted searches/snippets around the changed locations, never print the full file or rerun an unbounded whole-file diff.

- **Direction A (`-` lines)** — every deleted/replaced piece of original text must be something this round's need actually asked to change; everything else in the original (formatting, indentation, comments) stays untouched
- **Direction B (`+` lines)** — every added piece of content must trace back to this round's need or this round's downloaded content; text/fields/`__SMART_PAGE__.database` calls/`databaseId`s/DOM that were rolled back or deleted in a previous round count as untraceable additions
- Both directions pass → proceed to stage 4 upload immediately. Out-of-scope change / untraceable addition → make one evidence-driven repair and re-run under §1.2's circuit breaker. Do not re-read the whole file as a verification step or keep applying the same kind of patch. If the rebuilt baseline-based approach still fails, stop committing and get the user's call.

Direction B is mandatory: direction A alone won't catch old content written back, and a leftover `__SMART_PAGE__.database.*` call pollutes the §6.5 reference-set diff, causing an unlinked table to get `link`ed again by mistake.

### 5.3 Write-read-back verification on the record-write path (checkpoint 4 · hard gate)

When this round's change adds or modifies logic that persists records through `__SMART_PAGE__.database` (form submit → `addRecord`/`updateRecord`, image/attachment upload chains), verify the write target end-to-end before Stage 4 upload:

1. Pull the schema via `database/get_database_schema.py --database-id <id>` and state explicitly which field(s) the user's view (table column / kanban card) displays for this data.
2. Insert one `[TEST]` record via `database/batch_add_database_records.py`, using the same field names and value structures the edited page code produces (structure per `database/params-reference.md` §PropertyValue; image/attachment values carry a hosted `https` URL per `database-sdk-contract.md`, never `data:` / `blob:`).
3. Read back via `database/get_database_record.py` on the new record id and assert: the record exists; the key value landed in the **expected field**, not a different field of overlapping semantics (image vs attachment, old column vs new column); an image `imageUrl` is an `https` URL.
4. Delete the `[TEST]` record via `database/batch_delete_database_records.py` on both the pass and fail paths — a self-created test record, so the `database/entry.md` §11 gate does not apply; if verification aborts, clean the leftover on next contact and before delivery.

Any assertion fails → the write path is wrong: fix the page code and redo §5.3 before Stage 4.

### HTML element location and pnid recording rules

`pnid` comes from an HTML element's `data-page-node-id` attribute and tells the backend which page node this round's change corresponds to. Locate the target element per the priority below and record this round's `pnid` (omit it if none is found):

1. Explicit `pnid=<id>` / `data-page-node-id=<id>` from the user, an upstream module, or a comment → the matching element is the edit target.
2. Comment-based revision → read `pnid` from `thread.props.pageAnchors[]`, preferring the first that matches an element in the HTML.
3. Plain CSS selector → use it to find the element, but read the real `data-page-node-id` from the matched element or its nearest ancestor for `--pnid`; a CSS selector itself is never the `pnid`.
4. Text / screenshot description / natural-language location → search the HTML for the target text or structure, then take the matched element or its nearest ancestor carrying `data-page-node-id`.
5. Deleting an element → record its `data-page-node-id` (or the nearest ancestor's) before deleting.
6. CSS/JS-only change → take the first clearly affected target HTML element, or its nearest ancestor carrying `data-page-node-id`.
7. Global styles, global script logic, dynamically generated DOM, or no locatable `data-page-node-id` → don't pass `--pnid`; commit directly.

## 6. Comment-based revision flow

The user asks to edit the page based on comments; the input includes the Page `nodeId`, optionally a `discussionId`. This is an input branch of the standard edit flow: pull the comments first, then enter §5.

Pull the comments:

```bash
# a specific comment thread
python3 "${CODEBUDDY_SKILL_DIR}/manage/get_node_comments.py" --node-id "<page_node_id>" --discussion-id "<discussion_id>"
# all comments on the node
python3 "${CODEBUDDY_SKILL_DIR}/manage/get_node_comments.py" --node-id "<page_node_id>"
```

Stdout is a `KS_DOC_COMMENTS` receipt line followed by a JSON array; each thread carries `discussionId`, `resolved`, `props.pageAnchors[]` (each anchor has `pnid` / `tag` / `textContent`), and `comments[].plainText`.

For each comment to process:

1. Take `pnid` from `thread.props.pageAnchors[]` and locate the target element per "HTML element location and pnid recording rules."
2. Modify that element or its necessary child elements based on `comments[].plainText` and `anchorText`.
3. No `pnid` matches the HTML → search by `textContent` / `anchorText`; still nothing → don't edit blindly — tell the user the comment anchor is stale or the page version has changed.

Then continue with §5 stages 3.5–5 (self-checks, upload, commit). For `--pnid`, pass the `pnid` of the first `pageAnchors[]` entry successfully matched and edited this round; `--message` is a Chinese description of 50 characters or fewer.

Key rules:

- With a `discussionId`, only process that thread; without one, process every active comment on the node together.
- `discussionId` is only used to pull comments and trace the receipt — it's not a transaction ID, and is never passed to `commit_page_transaction.py`.
- A comment revision commits a new Page version directly — it never generates a doc review card.
- Multiple comments default to merging into a single transaction commit, unless the user asks to split them or the asks conflict.
- Resolved threads aren't returned by default; pass `--include-resolved` to include them.

## 6.5 Relation sync: register page ↔ database relation changes made during an edit (need)

If this round's edit changes the set of databases the page references (adding or removing an `__SMART_PAGE__.database.*` SDK call for some `databaseId`, or the user asks to link/unlink a table), `commit` does not sync the backend relation table — register it separately. Reference set unchanged → don't touch the relation.

Sequence: after committing the new version (§5 stages 1–5), pull registered relations via `entry.md`'s "Relation" `list` action, diff them against the `databaseId` set actually referenced in the edited HTML, `link` newly referenced ones, `unlink` no-longer-referenced ones. For a workbench, compare the union of frontend and private backend references per `workbench-flow.md` §5; an HTML-only edit must not unlink a backend CSV. Commands, params, and idempotency semantics follow `entry.md`'s "Relation" section. When unsure whether a `databaseId` is still referenced, keep the link until its usage is verified — never unlink from memory.

## 6.6 Fault-fix branch (user reports a problem with the page)

The user reports a problem with a hosted page (messed up / squeezed on mobile / data missing / stats wrong / white screen / errors on open / too slow / images broken) and gives the `nodeId` / link. This is an input branch of the standard edit flow: diagnose first, then edit via §5. Only the diagnosis orchestration is added here:

```
1. Pull the artifact per §5 stages 1-2
2. Diagnose: run lint on the working-copy HTML (commands below); map each FAIL/WARN to the user's symptom per §6.6.1
3. Fix per the matched rule's reason (each lint error's reason carries its own fix)
4. Re-run only the symptom-matched lint after the fix; the same FAIL gets at most two repair rounds, then use the documented `--ack` for a confirmed quality false positive or stop on a hard data-integrity failure
5. Continue with §5 stages 3.5–5 (self-checks, upload, commit)
6. If the page is published → ask about syncing to the published state per §5.1
```

Diagnosis commands (artifact already in `<tmp_dir>`):

```bash
# All pages (errors / performance / security / UX / mobile)
python3 "${CODEBUDDY_SKILL_DIR}/page/lint_page_quality.py" --html "<tmp_dir>/index.html" --has-database
# Pages linked to a database (data integrity): take the schema from the real table
python3 "${CODEBUDDY_SKILL_DIR}/database/get_database_schema.py" --database-id "<database_id>"
python3 "${CODEBUDDY_SKILL_DIR}/page/lint_database_sdk_usage.py" --schema '<schema JSON>' --html "<tmp_dir>/index.html"
```

For a Page with a private backend, add `--workbench` to the SDK check and follow `workbench-flow.md` §4; do not add direct frontend CSV calls to satisfy ordinary Page lint rules.

### 6.6.1 Symptom → problem-class mapping

The user speaks in symptoms; lint outputs rule numbers. Lock the class here first, then find the matching rule in the lint output:

1. Messed up / squeezed on mobile / horizontal scrolling — Mobile compat (PQ201-205) → add viewport / `@media` single-column collapse / `img max-width` (patterns: `beautify/beautify-guide.md` "Mobile adaptation hard rules")
2. Data missing / stats wrong / others' additions invisible — Data integrity (DSDK014/015) → add `hasMore`/`nextCursor` follow-up paging to pull the full set
3. White screen on open / nothing shows — Robustness (PQ001-004) → fix syntax / add `.catch` / add the `__SMART_PAGE__` existence guard
4. Errors on open — JS errors (PQ001-003) → locate the syntax / chain problem from the error
5. Slow to load — Performance (PQ101-104/109) → lazy loading / async-defer / large base64 → hosted direct links / batch-render large lists
6. Images broken — Dead resources (PQ007 + image hosting) → local paths and third-party hotlinks re-hosted per `image-hosting.md`
7. Content shown is fake / sample data — Mock fallback (DSDK016) → delete the fake data in catch; show an empty state instead

Fix only the class selected from the user's symptom. Other WARN/FAIL findings are reported as follow-up candidates, not repaired in this transaction.

### 6.6.2 Two exits from the diagnosis

- Lint has hits → fix per the rule, then steps 4–6 above.
- Lint passes but the symptom persists → compare published vs. editing artifacts (`download_page_artifacts.py --source publish --path <rel>` vs this round's working copy); if the published state is stale, guide the sync per §5.1; if they match, treat it as a runtime problem outside lint coverage — explain to the user and investigate; never change things blindly.

The fix commit's `--message` states what was fixed, in ≤50 Chinese characters.

## 7. Concurrency and versioning rules

- `prepare_page_edit.py` uses the transaction's current `baseVersion` and CDN directory internally; only its downloaded `.baseline/<path>` files may serve as the edit baseline. Do not list, curl, or download a substitute through another script.
- Every transaction re-downloads the files this round will edit. Other HTML files in the package stay on the server and are filled in by commit from `baseVersion`.
- The Nth edit within the same round is still a complete edit: redo from §5 stage 1 (reopen the transaction → re-download → re-save the baseline). The previous local directory, baseline copy, or artifact text carried in context must never be treated as the baseline. `--cleanup-dir` physically enforces this after a successful commit and after a `19901` version conflict.
- Content is authoritative from what was downloaded this round — when it disagrees with context memory or a previous round's artifact, the download wins (covers the user rolling the page back).
- What carries across rounds: the user's confirmed intent and agreed terms, already-hosted image COS direct links, knowledge of `databaseId` and the schema; `pnid` is only a lead, re-verified against this round's HTML. Never carry forward file-content copies or what the page looked like.
- This transaction's `baseVersion` / version fields exist for transactional consistency (optimistic-lock conflict detection) only, and are NOT a rollback entry point from this edit flow. User-facing page history rollback IS supported — via `manage/entry.md`'s `space.history.*` (`list-versions` / `get-version` / `revert-version`): asked to roll a page back to a previous version, follow that flow (read-back + confirm first; produces a new version). Never drive a rollback from this edit transaction.
- Capability claims need grep evidence: only commands actually found in this skill's docs count as supported; a grep that returns nothing means not supported — never infer support from version numbers, artifacts, or API shapes.
- `commit` hits a status/version conflict code from `SKILL.md` → the current transaction can no longer be used; `--cleanup-dir` is already gone; redo the entire edit flow from §5 step 1 (new temp dir, re-download from the new transaction `url`).
- Concurrent-edit circuit breaker: 3 consecutive version conflicts within the same task → stop retrying, tell the user concurrent edits were detected and editing is paused to avoid overwriting their changes; wait for their go-ahead, then redo from §5 step 1.
- `upload` / `commit` fails on transaction expiry → handle as a failure and restart the edit flow.

## 8. Security and boundaries

- Never output a token, cookie, raw endpoint response, COS header, or COS **presigned** `uploadUrl` / signed query string. Artifact downloads stay inside `prepare_page_edit.py`; uploads stay inside the finalizer's `upload_page_artifact.py` helper.
- Only upload files that were actually modified and passed the §5.2 two-way self-check; don't upload unmodified files just to have a "complete version."
- `work_dir` (including `.baseline/`) is round-local only: never upload it as an artifact and never expose it as a deliverable or preview. Normal-path cleanup is owned by `finalize_page_edit.py`; direct `commit_page_transaction.py --cleanup-dir` is recovery/debug only. The receipt gives only the remote `url` returned by commit, never a local path.
