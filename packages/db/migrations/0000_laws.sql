CREATE TABLE "articles" (
	"version_id" text NOT NULL,
	"number" integer NOT NULL,
	"path" text[] NOT NULL,
	"text" text NOT NULL,
	"content_hash" text NOT NULL,
	"id" text GENERATED ALWAYS AS (version_id || ':' || number::text) STORED NOT NULL,
	CONSTRAINT "articles_version_id_number_pk" PRIMARY KEY("version_id","number"),
	CONSTRAINT "articles_id" UNIQUE("id"),
	CONSTRAINT "articles_number_positive" CHECK ("articles"."number" > 0),
	CONSTRAINT "articles_text_not_empty" CHECK (length("articles"."text") > 0)
);
--> statement-breakpoint
CREATE TABLE "law_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"law_id" text NOT NULL,
	"document_number" text NOT NULL,
	"adopted_on" date NOT NULL,
	"published_on" date NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"article_count" integer NOT NULL,
	"source_url" text NOT NULL,
	"source_publisher" text NOT NULL,
	"source_sha256" text NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "law_versions_period" CHECK ("law_versions"."effective_to" IS NULL OR "law_versions"."effective_to" > "law_versions"."effective_from")
);
--> statement-breakpoint
CREATE TABLE "laws" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"short_title" text NOT NULL,
	"type" text NOT NULL,
	"issuer" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_version_id_law_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."law_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "law_versions" ADD CONSTRAINT "law_versions_law_id_laws_id_fk" FOREIGN KEY ("law_id") REFERENCES "public"."laws"("id") ON DELETE no action ON UPDATE no action;