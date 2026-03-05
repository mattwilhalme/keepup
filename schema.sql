-- ============================================================
-- KEEPUP — Supabase Schema
-- Run this in your Supabase SQL editor
-- ============================================================

-- Enable required extensions
create extension if not exists "uuid-ossp";
create extension if not exists "pg_cron";

-- ============================================================
-- USERS (extends Supabase auth.users)
-- ============================================================
create table public.users (
  id uuid references auth.users(id) on delete cascade primary key,
  email text not null,
  digest_frequency text not null default 'daily' check (digest_frequency in ('realtime', 'daily', 'weekly')),
  email_enabled boolean not null default true,
  sms_enabled boolean not null default false,
  phone text,
  capture_token text unique default encode(gen_random_bytes(24), 'hex'),
  is_editor boolean not null default false,
  created_at timestamptz not null default now()
);

-- Auto-create user profile on signup
create or replace function public.handle_new_user()
returns trigger as $$
begin
  insert into public.users (id, email)
  values (new.id, new.email);
  return new;
end;
$$ language plpgsql security definer;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ============================================================
-- STORIES — the main thread/narrative containers
-- ============================================================
create table public.stories (
  id uuid primary key default uuid_generate_v4(),
  title text not null,
  slug text not null unique,
  tag text,
  description text,
  editor_note text,
  status text not null default 'active' check (status in ('active', 'archived', 'draft')),
  is_public boolean not null default true,
  created_by uuid references public.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index stories_slug_idx on public.stories(slug);
create index stories_status_idx on public.stories(status);

-- ============================================================
-- FEED SOURCES — RSS feeds and alert sources to ingest
-- ============================================================
create table public.feed_sources (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  rss_url text not null unique,
  type text not null default 'rss' check (type in ('rss', 'reddit', 'google_alert')),
  category text,
  active boolean not null default true,
  last_fetched_at timestamptz,
  fetch_error text,
  created_at timestamptz not null default now()
);

-- ============================================================
-- INBOX ITEMS — raw ingested items awaiting editor review
-- ============================================================
create table public.inbox_items (
  id uuid primary key default uuid_generate_v4(),
  headline text not null,
  source_name text not null,
  source_url text not null,
  published_at timestamptz,
  suggested_story_id uuid references public.stories(id) on delete set null,
  suggestion_confidence float default 0,
  dismissed boolean not null default false,
  dismissed_at timestamptz,
  is_reddit boolean not null default false,
  raw_feed_data jsonb,
  created_at timestamptz not null default now()
);

create index inbox_items_dismissed_idx on public.inbox_items(dismissed);
create index inbox_items_story_idx on public.inbox_items(suggested_story_id);
create unique index inbox_items_url_idx on public.inbox_items(source_url);

-- ============================================================
-- STORY ITEMS — editor-approved items attached to a story
-- ============================================================
create table public.story_items (
  id uuid primary key default uuid_generate_v4(),
  story_id uuid not null references public.stories(id) on delete cascade,
  headline text not null,
  source_name text not null,
  source_url text not null,
  published_at timestamptz,
  editor_note text,
  is_reddit boolean not null default false,
  approved_by uuid references public.users(id),
  approved_at timestamptz not null default now(),
  inbox_item_id uuid references public.inbox_items(id) on delete set null,
  created_at timestamptz not null default now()
);

create index story_items_story_idx on public.story_items(story_id);
create index story_items_approved_at_idx on public.story_items(approved_at desc);

-- ============================================================
-- FOLLOWS — users following story threads
-- ============================================================
create table public.follows (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references public.users(id) on delete cascade,
  story_id uuid not null references public.stories(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique(user_id, story_id)
);

create index follows_user_idx on public.follows(user_id);
create index follows_story_idx on public.follows(story_id);

-- ============================================================
-- DIGEST LOG — track what was sent so we don't duplicate
-- ============================================================
create table public.digest_log (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references public.users(id) on delete cascade,
  story_id uuid not null references public.stories(id) on delete cascade,
  sent_at timestamptz not null default now(),
  item_count int not null default 0,
  last_item_id uuid references public.story_items(id)
);

create index digest_log_user_idx on public.digest_log(user_id);
create index digest_log_sent_at_idx on public.digest_log(sent_at desc);

-- ============================================================
-- CAPTURED URLS — URLs saved via bookmarklet/shortcut/extension
-- ============================================================
create table public.captured_urls (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references public.users(id) on delete cascade,
  url text not null,
  headline text,
  matched_story_id uuid references public.stories(id) on delete set null,
  match_confidence float default 0,
  status text not null default 'pending' check (status in ('pending', 'matched', 'created', 'dismissed')),
  created_at timestamptz not null default now()
);

create index captured_urls_user_idx on public.captured_urls(user_id);

-- ============================================================
-- FOLLOWER COUNT VIEW — denormalized for performance
-- ============================================================
create or replace view public.story_follower_counts as
  select story_id, count(*) as follower_count
  from public.follows
  group by story_id;

-- ============================================================
-- UPDATED_AT trigger for stories
-- ============================================================
create or replace function public.update_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

create trigger stories_updated_at
  before update on public.stories
  for each row execute procedure public.update_updated_at();

-- ============================================================
-- ROW LEVEL SECURITY
-- ============================================================

alter table public.users enable row level security;
alter table public.stories enable row level security;
alter table public.feed_sources enable row level security;
alter table public.inbox_items enable row level security;
alter table public.story_items enable row level security;
alter table public.follows enable row level security;
alter table public.digest_log enable row level security;
alter table public.captured_urls enable row level security;

-- Users: can only read/update their own profile
create policy "users_select_own" on public.users for select using (auth.uid() = id);
create policy "users_update_own" on public.users for update using (auth.uid() = id);

-- Stories: public stories readable by all, editors can do everything
create policy "stories_select_public" on public.stories for select using (is_public = true);
create policy "stories_editor_all" on public.stories for all using (
  exists (select 1 from public.users where id = auth.uid() and is_editor = true)
);

-- Story items: readable by all authenticated users
create policy "story_items_select" on public.story_items for select using (auth.role() = 'authenticated');
create policy "story_items_editor_all" on public.story_items for all using (
  exists (select 1 from public.users where id = auth.uid() and is_editor = true)
);

-- Inbox: editor only
create policy "inbox_editor_all" on public.inbox_items for all using (
  exists (select 1 from public.users where id = auth.uid() and is_editor = true)
);

-- Feed sources: editor only
create policy "feed_sources_editor_all" on public.feed_sources for all using (
  exists (select 1 from public.users where id = auth.uid() and is_editor = true)
);

-- Follows: users manage their own
create policy "follows_select_own" on public.follows for select using (auth.uid() = user_id);
create policy "follows_insert_own" on public.follows for insert with check (auth.uid() = user_id);
create policy "follows_delete_own" on public.follows for delete using (auth.uid() = user_id);

-- Captured URLs: users manage their own
create policy "captured_select_own" on public.captured_urls for select using (auth.uid() = user_id);
create policy "captured_insert_own" on public.captured_urls for insert with check (auth.uid() = user_id);

-- Digest log: users read their own
create policy "digest_log_select_own" on public.digest_log for select using (auth.uid() = user_id);

-- ============================================================
-- SEED: starter feed sources
-- ============================================================
insert into public.feed_sources (name, rss_url, type, category) values
  ('Reuters - Top News', 'https://feeds.reuters.com/reuters/topNews', 'rss', 'general'),
  ('AP News - Top Headlines', 'https://feeds.apnews.com/rss/topnews', 'rss', 'general'),
  ('BBC News - World', 'http://feeds.bbci.co.uk/news/world/rss.xml', 'rss', 'general'),
  ('The Guardian - World', 'https://www.theguardian.com/world/rss', 'rss', 'general'),
  ('NPR News', 'https://feeds.npr.org/1001/rss.xml', 'rss', 'general'),
  ('Politico', 'https://rss.politico.com/politics-news.xml', 'rss', 'politics'),
  ('The Hill', 'https://thehill.com/feed/', 'rss', 'politics'),
  ('Axios', 'https://api.axios.com/feed/', 'rss', 'general'),
  ('The Verge', 'https://www.theverge.com/rss/index.xml', 'rss', 'tech'),
  ('TechCrunch', 'https://techcrunch.com/feed/', 'rss', 'tech'),
  ('Ars Technica', 'http://feeds.arstechnica.com/arstechnica/index', 'rss', 'tech'),
  ('CNBC - Top News', 'https://www.cnbc.com/id/100003114/device/rss/rss.html', 'rss', 'business'),
  ('MarketWatch', 'http://feeds.marketwatch.com/marketwatch/topstories/', 'rss', 'business'),
  ('ProPublica', 'https://feeds.propublica.org/propublica/main', 'rss', 'investigative'),
  ('Vox', 'https://www.vox.com/rss/index.xml', 'rss', 'general'),
  ('Reddit - r/news', 'https://www.reddit.com/r/news/.rss', 'reddit', 'general'),
  ('Reddit - r/worldnews', 'https://www.reddit.com/r/worldnews/.rss', 'reddit', 'general'),
  ('Reddit - r/politics', 'https://www.reddit.com/r/politics/.rss', 'reddit', 'politics'),
  ('Reddit - r/technology', 'https://www.reddit.com/r/technology/.rss', 'reddit', 'tech'),
  ('Reddit - r/business', 'https://www.reddit.com/r/business/.rss', 'reddit', 'business');
