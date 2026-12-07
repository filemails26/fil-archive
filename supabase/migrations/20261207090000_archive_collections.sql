create table archive.collections (
  name text primary key check (length(btrim(name)) between 1 and 100)
);

insert into archive.collections(name)
select distinct name from archive.tags
where length(btrim(name)) between 1 and 100;

grant select, insert on archive.collections to archive_web;
