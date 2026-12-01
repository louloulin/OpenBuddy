# image-hosting — Image Hosting (mandatory precondition for online HTML delivery)

> **Scope**: HTML entering the platform through `import-flow.md`, plus image references added or replaced by an `edit-flow.md` transaction. A new import has no trusted baseline, so its complete final HTML is checked. An existing Page edit has a transaction baseline, so only image-reference deltas introduced by this round are checked and hosted.
>
> **Preferred image source = hosted direct link**: images in the HTML should **preferentially** use the exact `json.url` returned by `manage/upload_image.py`. Do not infer trust from a hostname: CDN domains vary by environment and private deployment, while substring rules can trust lookalike domains. The upload response is the authority for this round.
>
> **Base64 inlining: new images must use a hosted link; existing base64 stays untouched**
> - **Images added or replaced in this round (ones we're writing into the HTML ourselves)**: always upload first to get a hosted COS direct link — **do not** write them as `data:image/...;base64,...` (covers `<img src>`, `srcset`, CSS `url(...)`, and JS-built data URLs). Reason: bloated output can hit import/transaction-commit size limits, slows first-paint and mobile load, can't be reused, and is unfriendly to diffing and incremental edits. Only fall back to base64 temporarily — and note it in the receipt — when hosted upload keeps failing and delivery can't wait.
> - **Existing inline base64 images already in the page**: **may stay as-is, no need to convert or clean up**, and this does not fail the delivery check either; only touch them when the user explicitly asks to "switch inline images to hosted links."
>
> **Existing image sources**: unchanged third-party links and unchanged inline base64 already present in an existing Page are legacy content, not a blocker for an unrelated edit. Do not migrate them unless the user asks to replace/migrate those images or this round changes their references. If encountered, they may be reported as non-blocking migration debt; never expand an unrelated edit into a historical-image rewrite.

### Execution order

1. **Choose the candidate set**:
   - New import → every image reference in the final HTML.
   - Existing Page edit → compare the untouched baseline with the working copy and take only image references added or replaced in this round. A reference present unchanged in both files is outside this task.
   - Static `<img src/srcset>` participates in the automated check below. When changed lines contain CSS `url(...)`, `<source>`, `<video poster>`, or JS-built image URLs, inspect those changed references manually under the same delta rule.
2. **Classify each candidate reference's source type**:
   - Starts with `data:` (base64 / inline data URL) → **skip if it's an existing one** (keep as-is, don't route it into the hosting flow); if it's an image being added/replaced in this round, don't use base64 — upload it per step 3 and write the hosted direct link instead.
   - Relative path → if it's a file packaged together with the HTML upload (zip / directory import), skip it; if it **points to a local disk image** (won't be uploaded with the artifact), upload it locally per step 3 to get a hosted direct link.
   - `http:` / `https:` / protocol-relative `//` absolute link → unless that exact URL was returned by `manage/upload_image.py` in this round, submit it to that script. The backend recognizes its own current-environment URL and may return it unchanged; otherwise it rehosts the image. Never decide this from the domain text.
3. **Convert and record authority**: call `manage/upload_image.py` (usage in `manage/entry.md` §`manage/upload_image.py`) — use `--url "<original image URL>"` for absolute links, pass the path directly for local images; take the exact `json.url` from `KS_IMAGE_UPLOAD_OK`, write it into the artifact, and retain it as a trusted URL for this delivery. For an edit, pass each one to `finalize_page_edit.py` as a repeated `--trusted-image-url`. Never echo upload credentials / signed URLs to the user.
4. **Log failures**: if a conversion fails → record it in the failure list, never go silent, never leave a blank placeholder (see "Failure reporting" below).

### Pre-delivery self-check (must run before closing out)

**Check 1A · new import: every new absolute image URL has upload authority (hard gate)**: create an empty baseline and call the hosted artifact lint with every exact URL returned by `manage/upload_image.py`:

```bash
: > "<tmp_dir>/empty.html"
python3 "${CODEBUDDY_SKILL_DIR}/page/lint_hosted_page_edit.py" \
  --baseline "<tmp_dir>/empty.html" --html "<final.html>" \
  --artifact-path "index.html" \
  --trusted-image-url "<exact_upload_result_url_1>" \
  [--trusted-image-url "<exact_upload_result_url_2>"]
```

- `ok=true` / exit 0 means every detected absolute image reference is an exact upload result and no base64/local-absolute image was introduced.
- `HEDIT003/004/005` means fail: upload or replace the reported image and rerun. The check covers static HTML, CSS image declarations, and direct JS `src` / `poster` / `backgroundImage` assignments; inspect only dynamically assembled runtime URLs manually.

**Check 1B · existing Page edit (hard gate)**: the standard `finalize_page_edit.py --check-only` preflight compares each declared artifact with its baseline. Pass every exact upload result as repeated `--trusted-image-url`; a newly introduced absolute image URL not in that set fails with `HEDIT003`. Unchanged baseline references remain out of scope. Do not run an additional grep/diff image check.

**Check 2 · base64 inlining (delta self-check)**: confirm every image written or replaced this round uses a hosted direct link, with no newly introduced `data:image/...;base64`. For an existing edit, this is already enforced by preflight `HEDIT004`; do not run the shell diff below. The command is only for a new import, where there is no transaction baseline.

```bash
# New import: any output must be removed/hosted before delivery.
grep -Eoi 'data:image/[a-z0-9.+-]+;base64' "<final.html>" | sort | uniq -c
```

### Failure reporting (never go silent, never paper over it with a placeholder)

- **User-specified image**: clearly state which image(s) couldn't be hosted, why, and how the corresponding spot in the page is handled (swap for another / user uploads manually / accept leaving it blank).
- **User didn't specify an image**: first try to find a suitable on-theme image; if that also fails, report per the rule above.
- **Unacceptable fallbacks**: writing a local absolute path into the HTML, or leaving a third-party external link introduced/replaced by this round and calling it done. An unchanged historical third-party link is allowed only on the edit path described above. (Base64 for a new image is only an acceptable temporary fallback when upload keeps failing, and must be flagged in the receipt.)

---
