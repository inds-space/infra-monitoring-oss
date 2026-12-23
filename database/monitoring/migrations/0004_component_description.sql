-- Public status pages show a short explanation next to a component name, behind
-- an info affordance. Nullable, so existing rows need no backfill.

ALTER TABLE components ADD COLUMN public_description TEXT;
