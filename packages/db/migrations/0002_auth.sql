-- Better Auth's tables, in a schema of their own. Profiles stay in public.users.

create schema auth;

create table auth.users (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  email          text not null unique,
  email_verified boolean not null default false,
  image          text,
  handle         text not null,                    -- as chosen at sign-up; public.users has the current one
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table auth.sessions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users on delete cascade,
  token      text not null unique,
  expires_at timestamptz not null,
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on auth.sessions (user_id);

-- One row per way of signing in. Email and password is provider_id 'credential'.
create table auth.accounts (
  id                       uuid primary key default gen_random_uuid(),
  user_id                  uuid not null references auth.users on delete cascade,
  account_id               text not null,
  provider_id              text not null,
  password                 text,                   -- hashed
  access_token             text,
  refresh_token            text,
  id_token                 text,
  access_token_expires_at  timestamptz,
  refresh_token_expires_at timestamptz,
  scope                    text,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  unique (provider_id, account_id)
);
create index on auth.accounts (user_id);

create table auth.verifications (
  id         uuid primary key default gen_random_uuid(),
  identifier text not null,
  value      text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on auth.verifications (identifier);

-- A profile is created with its login, under the same id. If the handle is taken or
-- malformed, the whole sign-up fails, so neither can exist without the other.
create function auth.create_profile() returns trigger language plpgsql as $$
begin
  insert into public.users (id, handle, display_name) values (new.id, new.handle, new.name);
  return new;
end $$;

create trigger create_profile after insert on auth.users
  for each row execute function auth.create_profile();
