-- =============================================================================
-- 0004 - skill - guidance the server hands to its clients as skills
-- =============================================================================

-- How to use the graph and note tools well is guidance, not a tool
-- description: it would cost every listing of the tools. The server reads
-- these rows at start and serves each as a skill, a SKILL.md with a name and a
-- description, the way mcp-slack serves its own. The rows come from the
-- repeatable migration R_001_skill, so a new release updates them.

create table skill (
  name         text primary key check (name ~ '^[a-z][a-z0-9-]*$'),
  description  text not null check (length(description) between 1 and 1024),
  body         text not null
);

do $$
declare
  scope constant text := current_schema();
  role_name constant text := scope || '_user';
begin
  if exists (select 1 from pg_roles where rolname = role_name) then
    execute format('grant select on skill to %I', role_name);
  end if;
end
$$;

insert into platform_migrations (version, name) values (4, 'skill');
