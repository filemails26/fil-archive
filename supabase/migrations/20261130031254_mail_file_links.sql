alter table archive.attachment_occurrences add column drive_id text;
alter table archive.attachment_occurrences add column drive_account text
  check (drive_account in ('A','B'));

create table archive.message_drive_links (
  message_id text not null references archive.messages on delete cascade,
  source_url text not null,
  source_drive_id text not null,
  archive_drive_id text,
  primary key(message_id,source_url)
);
grant select on archive.message_drive_links to archive_web;
