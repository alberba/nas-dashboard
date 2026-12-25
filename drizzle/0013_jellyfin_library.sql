CREATE TABLE "jellyfin_library" (
	"id" text PRIMARY KEY NOT NULL,
	"summary" jsonb,
	"takenAt" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"nextAttemptAt" timestamp with time zone NOT NULL
);
