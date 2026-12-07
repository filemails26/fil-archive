create schema archive;
revoke all on schema archive from public;
create extension if not exists pg_trgm with schema extensions;

create table archive.threads (
  id text primary key,
  reasons jsonb not null
);
create table archive.messages (
  id text primary key,
  thread_id text not null references archive.threads,
  received_at timestamptz not null,
  subject text not null,
  sender text not null,
  recipients text[] not null,
  participants jsonb not null,
  body text not null,
  attachment_names text[] not null,
  attachment_types text[] not null,
  has_attachment boolean not null,
  search_vector tsvector generated always as
    (setweight(to_tsvector('simple', subject), 'A') ||
     setweight(to_tsvector('simple', body), 'B')) stored
);
create index messages_recent on archive.messages(received_at desc,id desc);
create index messages_thread on archive.messages(thread_id,received_at,id);
create index messages_search on archive.messages using gin(search_vector);
create index messages_subject on archive.messages using gin(subject extensions.gin_trgm_ops);

create table archive.documents (
  id text primary key,
  drive_id text unique,
  title text not null,
  path text[] not null,
  mime_type text not null,
  modified_at timestamptz,
  checksums jsonb not null
);
create index documents_title on archive.documents using gin(title extensions.gin_trgm_ops);
create table archive.contacts (email text primary key, name text not null);
create table archive.tags (
  kind text not null check (kind in ('thread','document')),
  entity_id text not null,
  name text not null,
  primary key(kind,entity_id,name)
);

create table archive.attachment_occurrences (
  message_id text not null references archive.messages on delete cascade,
  part_id text not null,
  filename text not null,
  mime_type text not null,
  inline boolean not null,
  byte_size bigint not null,
  primary key(message_id,part_id)
);

-- The custom schema is accessed by the server via Postgres, outside PostgREST.
revoke all on all tables in schema archive from public;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'archive_web') then
    create role archive_web nologin;
  end if;
end $$;
grant usage on schema archive, extensions to archive_web;
grant select on all tables in schema archive to archive_web;
grant insert,delete on archive.tags to archive_web;
