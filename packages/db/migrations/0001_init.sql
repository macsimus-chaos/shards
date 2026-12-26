-- Shards: initial schema. Needs PostgreSQL 15 or newer.

create type visibility    as enum ('private', 'public', 'friends', 'circle');
create type reply_policy  as enum ('everyone', 'friends', 'nobody');
create type circle_role   as enum ('owner', 'member');
create type invite_status as enum ('invited', 'accepted', 'declined');

-- People ---------------------------------------------------------------------

-- Profile only. Passwords, sessions and API tokens live in the auth library's tables.
create table users (
  id           uuid primary key default gen_random_uuid(),
  handle       text not null check (handle ~ '^[a-z0-9_]{2,30}$'),
  display_name text not null,
  created_at   timestamptz not null default now(),
  unique (handle)
);

-- One row per pair, so a friendship can't be true in only one direction.
create table friendships (
  user_low     uuid not null references users on delete cascade,
  user_high    uuid not null references users on delete cascade,
  requested_by uuid not null,
  created_at   timestamptz not null default now(),
  accepted_at  timestamptz,                        -- null while still a request
  primary key (user_low, user_high),
  check (user_low < user_high),
  check (requested_by in (user_low, user_high))
);
create index on friendships (user_high);

create table follows (
  follower_id uuid not null references users on delete cascade,
  followed_id uuid not null references users on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (follower_id, followed_id),
  check (follower_id <> followed_id)
);
create index on follows (followed_id);

create table blocks (
  blocker_id uuid not null references users on delete cascade,
  blocked_id uuid not null references users on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index on blocks (blocked_id);

create table mutes (
  muter_id   uuid not null references users on delete cascade,
  muted_id   uuid not null references users on delete cascade,
  created_at timestamptz not null default now(),
  primary key (muter_id, muted_id),
  check (muter_id <> muted_id)
);

create table circles (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  description text not null default '',
  created_at  timestamptz not null default now()
);

-- Ignoring an invitation just leaves it at 'invited'.
create table circle_members (
  circle_id  uuid not null references circles on delete cascade,
  user_id    uuid not null references users on delete cascade,
  role       circle_role   not null default 'member',
  status     invite_status not null default 'invited',
  invited_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  primary key (circle_id, user_id)
);
create index on circle_members (user_id);

-- Categories and templates ---------------------------------------------------

create table categories (
  id   uuid primary key default gen_random_uuid(),
  slug text not null unique,                       -- 'dream', 'book-review'
  name text not null
);

create table templates (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid references users on delete cascade,  -- null: built in
  category_id uuid references categories,
  name        text not null
);
create index on templates (owner_id);

-- Editing a template adds a version, so old Shards keep the fields they were written with.
create table template_versions (
  id          uuid primary key default gen_random_uuid(),
  template_id uuid not null references templates on delete cascade,
  version     int  not null check (version > 0),
  body        text not null default '',            -- starter Markdown
  -- [{"key": "rating", "label": "Rating", "type": "number", "required": true}, ...]
  fields      jsonb not null default '[]' check (jsonb_typeof(fields) = 'array'),
  created_at  timestamptz not null default now(),
  unique (template_id, version)
);

-- Shards ---------------------------------------------------------------------

create table shards (
  id                  uuid primary key default gen_random_uuid(),
  author_id           uuid not null references users,
  parent_id           uuid references shards,
  ancestor_ids        uuid[] not null default '{}', -- whole thread above; set by trigger
  visibility          visibility   not null default 'private',
  circle_id           uuid references circles,
  replies             reply_policy not null default 'everyone',
  title               text,
  body                text not null default '',    -- Markdown, the source of truth
  category_id         uuid references categories,
  template_version_id uuid references template_versions,
  fields              jsonb not null default '{}' check (jsonb_typeof(fields) = 'object'),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  edited_at           timestamptz,                 -- null: never edited; drives the "edited" mark
  deleted_at          timestamptz,                 -- kept, so replies still have a parent
  -- Postgres can't index unlimited text, so search covers the first 200,000 characters.
  search tsvector generated always as (
    setweight(to_tsvector('english', left(coalesce(title, ''), 1000)), 'A') ||
    setweight(to_tsvector('english', left(body, 200000)), 'B')
  ) stored,
  constraint circle_shards_have_a_circle check ((visibility = 'circle') = (circle_id is not null))
);
create index on shards (author_id, created_at desc);
create index on shards (circle_id, created_at desc) where circle_id is not null;
create index on shards (category_id, created_at desc) where category_id is not null;
create index on shards (created_at desc, id) where deleted_at is null;
create index on shards (parent_id);
create index on shards using gin (search);
create index on shards using gin (fields jsonb_path_ops);

create function set_shard_ancestors() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if new.parent_id is distinct from old.parent_id
       or new.ancestor_ids is distinct from old.ancestor_ids then
      raise exception 'a Shard cannot be moved to another thread';
    end if;
    return new;
  end if;
  if new.parent_id is null then
    new.ancestor_ids := '{}';
  else
    select p.ancestor_ids || p.id into new.ancestor_ids from shards p where p.id = new.parent_id;
  end if;
  return new;
end $$;

create trigger shard_ancestors before insert or update on shards
  for each row execute function set_shard_ancestors();

-- Earlier versions of a Shard, each with the audience it was written for.
create table shard_revisions (
  id          uuid primary key default gen_random_uuid(),
  shard_id    uuid not null references shards on delete cascade,
  title       text,
  body        text not null,
  fields      jsonb not null,
  visibility  visibility not null,
  circle_id   uuid references circles,
  replaced_at timestamptz not null default now()
);
create index on shard_revisions (shard_id, replaced_at desc);

-- Private Shards keep no history: nobody replied to them, and an old draft must not
-- surface if the Shard is shared later.
create function record_shard_edit() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  if old.visibility <> 'private'
     and (new.title, new.body, new.fields) is distinct from (old.title, old.body, old.fields) then
    insert into shard_revisions (shard_id, title, body, fields, visibility, circle_id)
    values (old.id, old.title, old.body, old.fields, old.visibility, old.circle_id);
    new.edited_at := now();
  end if;
  return new;
end $$;

create trigger shard_edit before update on shards
  for each row execute function record_shard_edit();

create table shard_tags (
  shard_id uuid not null references shards on delete cascade,
  tag      text not null check (tag = lower(tag) and tag !~ '\s' and tag <> ''),
  primary key (shard_id, tag)
);
create index on shard_tags (tag);

-- Rebuilt from the body whenever a Shard is saved.
--   [[<shard id>|Any label]]  points at a Shard and survives renames (target_id)
--   [[Some title]]            points at nothing yet, as in Obsidian  (target_title)
create table shard_links (
  source_id    uuid not null references shards on delete cascade,
  target_id    uuid references shards on delete cascade,
  target_title text,
  check (num_nonnulls(target_id, target_title) = 1),
  unique nulls not distinct (source_id, target_id, target_title)
);
create index on shard_links (target_id);
create index on shard_links (lower(target_title));

-- Permissions ----------------------------------------------------------------
-- The same rules as packages/permissions, for queries that return many Shards.
-- test/parity.test.ts checks that the two agree. viewer is null when signed out.

-- Whether an author's visibility setting admits the viewer, ignoring any thread.
create function in_audience(viewer uuid, author uuid, setting visibility, circle uuid) returns boolean
language sql stable as $$
  select case
    when author = viewer then true
    when setting = 'public' then true
    when viewer is null or setting = 'private' then false
    when exists (
      select from blocks b
      where (b.blocker_id, b.blocked_id) in ((viewer, author), (author, viewer))
    ) then false
    when setting = 'friends' then exists (
      select from friendships f
      where f.user_low  = least(viewer, author)
        and f.user_high = greatest(viewer, author)
        and f.accepted_at is not null
    )
    when setting = 'circle' then exists (
      select from circle_members m
      where m.circle_id = circle and m.user_id = viewer and m.status = 'accepted'
    )
    else false
  end
$$;

-- Everything the viewer may see. Every list, search and tag page starts here.
create function visible_shards(viewer uuid) returns setof shards
language sql stable as $$
  select s.* from shards s
  where s.deleted_at is null
    and (s.author_id = viewer or (
      in_audience(viewer, s.author_id, s.visibility, s.circle_id)
      and not exists (
        select from shards a
        where a.id = any (s.ancestor_ids)
          and not in_audience(viewer, a.author_id, a.visibility, a.circle_id)
      )
    ))
$$;

create function feed_shards(viewer uuid) returns setof shards
language sql stable as $$
  select s.* from visible_shards(viewer) s
  where not exists (select from mutes m  where m.muter_id   = viewer and m.muted_id   = s.author_id)
    and not exists (select from blocks b where b.blocker_id = viewer and b.blocked_id = s.author_id)
$$;

-- Shards linking to this one. Links from Shards the viewer can't see stay hidden.
create function backlinks(viewer uuid, target uuid) returns setof shards
language sql stable as $$
  select s.* from visible_shards(viewer) s
  join shard_links l on l.source_id = s.id
  where l.target_id = target
    and exists (select from visible_shards(viewer) t where t.id = target)
$$;

-- A Shard's earlier versions. You must be able to see the Shard now, and have been in
-- the audience each version was written for: widening a Shard doesn't widen its past.
create function shard_history(viewer uuid, shard uuid) returns setof shard_revisions
language sql stable as $$
  select r.* from visible_shards(viewer) s
  join shard_revisions r on r.shard_id = s.id
  where s.id = shard
    and in_audience(viewer, s.author_id, r.visibility, r.circle_id)
$$;
