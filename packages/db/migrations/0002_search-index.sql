CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "article_index" (
	"version_id" text NOT NULL,
	"number" integer NOT NULL,
	"index_version" text NOT NULL,
	"content_hash" text NOT NULL,
	"terms" "tsvector" NOT NULL,
	"term_count" integer NOT NULL,
	"embedding" vector(1024) NOT NULL,
	CONSTRAINT "article_index_version_id_number_pk" PRIMARY KEY("version_id","number")
);
--> statement-breakpoint
ALTER TABLE "laws" ADD COLUMN "aliases" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "article_index" ADD CONSTRAINT "article_index_version_id_number_articles_version_id_number_fk" FOREIGN KEY ("version_id","number") REFERENCES "public"."articles"("version_id","number") ON DELETE cascade ON UPDATE no action;