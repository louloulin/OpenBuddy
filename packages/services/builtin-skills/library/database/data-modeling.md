# Data modeling — entity boundaries before schema creation

Use this gate before creating tables, generating CSV files, or designing CSV-backed Pages. A table owns one schema and one kind of record.

## 1. Choose table boundaries

Prefer the fewest tables that keep each schema coherent. Keep one table when rows share the same identity, lifecycle, and core field meanings.

Split only when either condition is true:

- Records are created, updated, deleted, or referenced independently and have their own lifecycle.
- Keeping them together would produce cohesive field groups that apply to different rows, making the table materially wide and sparse.

Do not split a cohesive schema for optional fields or an arbitrary column limit. Statuses, tags, categories, UI sections, and reusable labels remain ordinary fields unless users manage their own records, metadata, permissions, or lifecycle. When uncertain, keep one table.

A `type` / category field may classify variants of the same entity that share a core schema; it must not disguise unrelated entities in one sparse table. If the user explicitly requests one denormalized file, treat it as a flattened export rather than the editable source model.

## 2. Add references only when needed

Every record receives a backend `record_id`; creating a table does not require an extra ID field. A table with no cross-table relationship needs no reference field.

The schema has no relation-property contract. Store backend record IDs in text reference fields:

- One-to-many: store the parent record's `record_id` on the child record.
- One-to-one: separate different lifecycles and store one side's `record_id`; otherwise merge them.
- Many-to-many: create a junction table containing both records' `record_id` values.

Add a business ID only when supplied by the user or required for import mapping, an external system, or idempotent upsert. Never use mutable names as relationship keys or copy all parent fields into child rows. References are application-level contracts: create and verify parent records first, then write dependent records with returned IDs.

## 3. Multi-entity workflow

1. Produce a short plan: record kind → table → owned fields → relationships.
2. Create one database per entity, plus junction databases only when needed.
3. Write and verify independent records first, then dependent records.
4. If a write fails, report the partial result and resume from that table instead of replaying successful writes.
5. For a Page, link every referenced database. Use `../page/workbench-flow.md` when UI behavior joins or mutates multiple tables.
6. For local deliverables, generate one CSV per entity. A flattened CSV may be an additional export, not the only editable source unless explicitly requested.

## 4. Mixed CSV input

When a discriminator (`type`, `record_type`, `entity`, etc.) selects mostly disjoint columns, split the input into one UTF-8 CSV per entity. Preserve source relationship keys only when needed to rebuild relationships, then map them to returned record IDs. Keep one table when the discriminator merely classifies variants sharing one schema.

## 5. Existing data

Do not silently split an existing populated wide table. Read its schema and records, propose the target tables and relationship mapping, and treat the change as a migration. Preserve the original until the new tables are created, populated, and verified; deleting old fields or records still requires the irreversible-write confirmation in `entry.md` §11.
