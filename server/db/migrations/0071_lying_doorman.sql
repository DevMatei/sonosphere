CREATE TABLE "wiki_versions" (
	"item_type" text NOT NULL,
	"item_id" integer NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "wiki_versions_item_type_item_id_pk" PRIMARY KEY("item_type","item_id")
);
