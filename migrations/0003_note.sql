-- =============================================================================
-- 0003 - note - what a reader learned about the code, kept on the symbol
-- =============================================================================

-- A note hangs on a symbol, a file or a whole project. It keeps a hash of the
-- symbol's definition as it was when the note was saved, so a reader is told
-- when the code changed since, and a note whose symbol is gone is listed as
-- orphaned. Notes are never deleted: withdrawing one keeps it, and a note that
-- replaces another names it, so the chain stays readable.

create table note (
  id            bigint generated always as identity primary key,
  project       bigint not null references project on delete cascade,
  file          text,
  symbol        text,
  kind          text not null check (kind in ('decision', 'dead_end', 'gotcha', 'reason')),
  body          text not null check (length(body) between 1 and 2000),
  body_hash     text,
  commit        text,
  link          text,
  replaces      bigint references note,
  saved_by      text not null,
  saved_at      timestamptz not null default now(),
  withdrawn_at  timestamptz,
  withdrawn_by  text,
  check (symbol is null or file is not null)
);

create index note_project_symbol on note (project, file, symbol) where withdrawn_at is null;

do $$
declare
  scope constant text := current_schema();
  role_name constant text := scope || '_user';
begin
  if exists (select 1 from pg_roles where rolname = role_name) then
    execute format('grant select, insert on note to %I', role_name);
    execute format('grant update (withdrawn_at, withdrawn_by) on note to %I', role_name);
  end if;
end
$$;

insert into platform_migrations (version, name) values (3, 'note');
