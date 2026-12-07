alter table archive.collections add column color text not null default 'teal'
  check (color in ('teal','amber','violet','rose','blue'));
grant update (color), delete on archive.collections to archive_web;
