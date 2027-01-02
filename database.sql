CREATE TABLE IF NOT EXISTS "users" (
  "id" SERIAL PRIMARY KEY,
  "login" VARCHAR(255) UNIQUE NOT NULL,
  "email" VARCHAR(255) UNIQUE,
  "password" VARCHAR(255) NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "channels" (
  "id" SERIAL PRIMARY KEY,
  "userId" INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name" VARCHAR(255) NOT NULL,
  "description" TEXT,
  "avatarUrl" VARCHAR(255),
  "bannerUrl" VARCHAR(255),
  "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_name_key;

-- Enforce the limit on new writes without truncating older logins or names.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'users'::regclass AND conname = 'users_login_length') THEN
    ALTER TABLE users ADD CONSTRAINT users_login_length CHECK (char_length(login) <= 50) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'channels'::regclass AND conname = 'channels_name_length') THEN
    ALTER TABLE channels ADD CONSTRAINT channels_name_length CHECK (char_length(name) <= 50) NOT VALID;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "videos" (
  "id" SERIAL PRIMARY KEY,
  "channelId" INTEGER NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "category" VARCHAR(255),
  "title" VARCHAR(255) NOT NULL,
  "description" TEXT,
  "videoUrl" VARCHAR(255) NOT NULL,
  "previewUrl" VARCHAR(255),
  "views" INTEGER DEFAULT 0,
  "duration" INTEGER,
  "visibility" VARCHAR(50) DEFAULT 'public',
  "allowComments" BOOLEAN DEFAULT TRUE,
  "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'videos' AND column_name = 'dominantColor'
  ) THEN
    ALTER TABLE videos RENAME COLUMN "dominantColor" TO "accentColor";
    ALTER TABLE videos ALTER COLUMN "accentColor" DROP NOT NULL;
    -- The old histogram values cannot identify an accent. Queue them for backfill once.
    UPDATE videos SET "accentColor" = NULL WHERE "accentColor" IS NOT NULL;
  END IF;
END $$;

ALTER TABLE videos ADD COLUMN IF NOT EXISTS "accentColor" VARCHAR(7);
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'videos'
      AND column_name = 'accentColor' AND is_nullable = 'YES'
  ) THEN
    UPDATE videos SET "accentColor" = '#808080' WHERE "accentColor" IS NULL AND "previewUrl" IS NULL;
    IF NOT EXISTS (SELECT 1 FROM videos WHERE "accentColor" IS NULL) THEN
      ALTER TABLE videos ALTER COLUMN "accentColor" SET NOT NULL;
    END IF;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "comments" (
  "id" SERIAL PRIMARY KEY,
  "channelId" INTEGER NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "videoId" INTEGER NOT NULL REFERENCES "videos"("id") ON DELETE CASCADE,
  "parentCommentId" INTEGER REFERENCES "comments"("id") ON DELETE CASCADE,
  "text" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS comments_video_roots_idx
  ON comments ("videoId", "createdAt" DESC, id DESC)
  WHERE "parentCommentId" IS NULL;

CREATE INDEX IF NOT EXISTS comments_parent_idx
  ON comments ("parentCommentId", "createdAt" DESC, id DESC)
  WHERE "parentCommentId" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "videoReactions" (
  "channelId" INTEGER NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "videoId" INTEGER NOT NULL REFERENCES "videos"("id") ON DELETE CASCADE,
  "reactionType" VARCHAR(10) NOT NULL CHECK ("reactionType" IN ('like', 'dislike')),
  "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("channelId", "videoId")
);

CREATE TABLE IF NOT EXISTS "subscriptions" (
  "subscriberChannelId" INTEGER NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE, 
  "subscribedToChannelId" INTEGER NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("subscriberChannelId", "subscribedToChannelId")
);

CREATE TABLE IF NOT EXISTS "watchHistory" (
  "channelId" INTEGER NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "videoId" INTEGER NOT NULL REFERENCES "videos"("id") ON DELETE CASCADE,
  "watchedAt" TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("channelId", "videoId", "watchedAt")
);

CREATE TABLE IF NOT EXISTS "watchLater" (
  "channelId" INTEGER NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "videoId" INTEGER NOT NULL REFERENCES "videos"("id") ON DELETE CASCADE,
  "createdAt" TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("channelId", "videoId")
);

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE OR REPLACE FUNCTION vt_fold(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT replace(lower(coalesce(value,'') COLLATE "und-x-icu"), 'ё','е')
$$;

-- Use a common alphabet for fuzzy matching, including on C-locale clusters.
CREATE OR REPLACE FUNCTION vt_roman(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT translate(replace(replace(replace(replace(replace(replace(replace(replace(
 vt_fold(value),'щ','shch'),'ш','sh'),'ч','ch'),'ж','zh'),'х','kh'),'ц','ts'),'ю','yu'),'я','ya'),
 'абвгдезийклмнопрстуфыэьъ','abvgdeziyklmnoprstufye')
$$;

CREATE OR REPLACE FUNCTION vt_words(value text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT to_tsvector('pg_catalog.russian'::regconfig,vt_fold(value) COLLATE "und-x-icu")
$$;

CREATE INDEX IF NOT EXISTS videos_search_title ON videos USING gin(vt_roman(title) gin_trgm_ops) WHERE visibility='public';
CREATE INDEX IF NOT EXISTS videos_search_words ON videos USING gin(vt_words(title)) WHERE visibility='public';
CREATE INDEX IF NOT EXISTS videos_search_description_trgm ON videos USING gin(vt_roman(description) gin_trgm_ops) WHERE visibility='public';
CREATE INDEX IF NOT EXISTS videos_search_description ON videos USING gin(vt_words(description)) WHERE visibility='public';
CREATE INDEX IF NOT EXISTS channels_search_name ON channels USING gin(vt_roman(name) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS channels_search_words ON channels USING gin(vt_words(name));

CREATE TABLE IF NOT EXISTS search_history (
 id SERIAL PRIMARY KEY,
 user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 term varchar(255) NOT NULL,
 searched_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS search_history_term ON search_history(user_id,vt_fold(term));
