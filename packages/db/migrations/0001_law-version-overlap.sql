-- Drizzle cannot express exclusion constraints, so this one is written by hand.
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
-- At most one version of a law is in force on any day, which makes "the text on date X" unambiguous.
-- The range includes its start and excludes its end; a null end is unbounded.
ALTER TABLE "law_versions" ADD CONSTRAINT "law_versions_no_overlap"
	EXCLUDE USING gist ("law_id" WITH =, daterange("effective_from", "effective_to", '[)') WITH &&);
