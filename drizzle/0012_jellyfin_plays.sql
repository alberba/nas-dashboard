CREATE TABLE "jellyfin_coverage" (
	"day" text PRIMARY KEY NOT NULL,
	"firstAt" timestamp with time zone NOT NULL,
	"observedMs" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jellyfin_plays" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "jellyfin_plays_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"playbackId" text NOT NULL,
	"itemId" text NOT NULL,
	"imageId" text,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"person" text NOT NULL,
	"device" text NOT NULL,
	"startedAt" timestamp with time zone NOT NULL,
	"lastSeenAt" timestamp with time zone NOT NULL,
	"watchedMs" bigint NOT NULL,
	"convertedMs" bigint NOT NULL,
	"hours" jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX "jellyfin_plays_playback_idx" ON "jellyfin_plays" USING btree ("playbackId","lastSeenAt");--> statement-breakpoint
CREATE INDEX "jellyfin_plays_last_seen_idx" ON "jellyfin_plays" USING btree ("lastSeenAt");