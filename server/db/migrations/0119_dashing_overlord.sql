ALTER TABLE "import_chunks" ALTER COLUMN "rows" SET DATA TYPE jsonb USING "rows"::jsonb;
