CREATE TABLE "import_feedback" (
	"job_id" integer NOT NULL,
	"mbid" text NOT NULL,
	"loved_at" integer NOT NULL,
	CONSTRAINT "import_feedback_job_id_mbid_pk" PRIMARY KEY("job_id","mbid")
);
--> statement-breakpoint
ALTER TABLE "import_feedback" ADD CONSTRAINT "import_feedback_job_id_import_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."import_jobs"("id") ON DELETE cascade ON UPDATE no action;