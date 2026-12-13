-- =============================================================================
-- 0002 - answer cache - language server answers kept per project and commit
-- =============================================================================

-- A graph walk asks the language server the same questions again and again:
-- references, incoming and outgoing calls, document symbols. On a clean
-- checkout the answers only depend on the commit, so each one is kept under
-- the project, the commit and the request. Paths in a request and an answer
-- are relative to the project, so computers with the same commit share them.
-- A different commit starts empty, so a cached answer never describes code
-- that moved.

create table answer_cache (
  project   bigint not null references project on delete cascade,
  commit    text not null,
  request   text not null,
  answer    jsonb not null,
  saved_at  timestamptz not null default now(),
  primary key (project, commit, request)
);

do $$
declare
  scope constant text := current_schema();
  role_name constant text := scope || '_user';
begin
  if exists (select 1 from pg_roles where rolname = role_name) then
    execute format('grant select, insert on answer_cache to %I', role_name);
  end if;
end
$$;

insert into platform_migrations (version, name) values (2, 'answer_cache');
