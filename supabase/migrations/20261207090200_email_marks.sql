alter table archive.messages
  add column starred boolean not null default false,
  add column important boolean not null default false;
grant update (starred, important) on archive.messages to archive_web;
