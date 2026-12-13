-- =============================================================================
-- 0001 - schema - languages, projects, checkouts, defaults and running servers
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Migration tracking
-- -----------------------------------------------------------------------------

create table if not exists platform_migrations (
  version     int primary key,
  name        text not null,
  applied_at  timestamptz not null default now()
);

create table if not exists platform_repeatable (
  name        text primary key,
  checksum    text not null,
  applied_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Tables
-- -----------------------------------------------------------------------------

-- One row per language server, the same for every computer
create table language (
  id            text primary key,
  command       text not null,
  args          jsonb not null default '[]',
  env           jsonb not null default '{}',
  extensions    text[] not null,
  init          text[] not null default '{}',
  configuration jsonb,
  capabilities  jsonb,
  settings      jsonb not null default '{}',
  updated_at    timestamptz not null default now()
);

-- The team's list of projects, a repository like axivo/mcp-lsp
create table project (
  id           bigint generated always as identity primary key,
  name         text not null unique,
  repo         text,
  branch       text,
  url          text,
  description  text,
  patterns     jsonb not null default '{}',
  preferences  jsonb not null default '{}'
);

-- A project can have several languages, like Ansible and TypeScript in one repository
create table project_language (
  project   bigint not null references project on delete cascade,
  language  text not null references language on delete cascade,
  primary key (project, language)
);

-- Where each computer cloned a project
create table checkout (
  project   bigint not null references project on delete cascade,
  computer  text not null,
  path      text not null,
  primary key (project, computer)
);

-- What a computer started last, per language, for the next session
create table session_default (
  computer  text not null,
  language  text not null references language on delete cascade,
  project   bigint not null references project on delete cascade,
  used_at   timestamptz not null default now(),
  primary key (computer, language)
);

-- Language servers running now, by the pid of their process, deleted on stop
create table running (
  computer    text not null,
  pid         int not null,
  language    text not null references language on delete cascade,
  project     bigint not null references project on delete cascade,
  started_by  text not null,
  started_at  timestamptz not null default now(),
  primary key (computer, pid)
);

-- -----------------------------------------------------------------------------
-- Import of an lsp.json file
-- -----------------------------------------------------------------------------

-- Imports an lsp.json given as jsonb, keeping whatever the database already has.
-- A checkout is added only for a project whose path exists on that computer,
-- the server passes the others in `missing`, and they answer `skipped`.
create function import_file(f jsonb, computer text, missing text[] default '{}')
returns table(kind text, name text, state text)
language plpgsql
set search_path from current
as $$
declare
  l record;
  p jsonb;
  proj bigint;
  added bigint;
begin
  for l in select key, value from jsonb_each(f->'servers') order by key loop
    insert into language (id, command, args, env, extensions, init, configuration, capabilities, settings)
    values (
      l.key,
      l.value->>'command',
      coalesce(l.value->'args', '[]'),
      coalesce(l.value->'env', '{}'),
      array(select jsonb_array_elements_text(l.value->'extensions')),
      coalesce(array(select jsonb_array_elements_text(coalesce(l.value->'init', '[]'))), '{}'),
      l.value->'configuration',
      l.value->'capabilities',
      coalesce(l.value->'settings', '{}')
    )
    on conflict (id) do nothing;
    kind := 'language';
    name := l.key;
    state := case when found then 'imported' else 'kept' end;
    return next;
    for p in select value from jsonb_array_elements(l.value->'projects') loop
      added := null;
      insert into project (name, url, description, patterns, preferences)
      values (p->>'name', p->>'url', p->>'description', coalesce(p->'patterns', '{}'), coalesce(p->'preferences', '{}'))
      on conflict on constraint project_name_key do nothing
      returning id into added;
      select project.id into proj from project where project.name = p->>'name';
      insert into project_language values (proj, l.key) on conflict do nothing;
      kind := 'project';
      name := p->>'name';
      state := case when added is null then 'kept' else 'imported' end;
      return next;
      kind := 'checkout';
      if p->>'name' = any(missing) then
        state := 'skipped';
      else
        insert into checkout values (proj, computer, p->>'path') on conflict do nothing;
        state := case when found then 'imported' else 'kept' end;
      end if;
      return next;
    end loop;
  end loop;
end
$$;

-- -----------------------------------------------------------------------------
-- Administration, callable without the server
-- -----------------------------------------------------------------------------

-- Adds a project, or changes the one with that name, and lists its languages
create function add_project(project_name text, languages text[], project_repo text default null, project_branch text default null, project_description text default null)
returns bigint
language plpgsql
set search_path from current
as $$
declare
  proj bigint;
begin
  insert into project (name, repo, branch, description)
  values (project_name, project_repo, project_branch, project_description)
  on conflict on constraint project_name_key do update
    set repo = coalesce(excluded.repo, project.repo),
        branch = coalesce(excluded.branch, project.branch),
        description = coalesce(excluded.description, project.description)
  returning id into proj;
  insert into project_language select proj, unnest(languages) on conflict do nothing;
  return proj;
end
$$;

-- Points a computer's checkout of a project at a path
create function set_checkout(project_name text, computer_name text, checkout_path text)
returns void
language plpgsql
set search_path from current
as $$
declare
  proj bigint;
begin
  select id into proj from project where name = project_name;
  if proj is null then
    raise exception 'No project named %', project_name;
  end if;
  insert into checkout values (proj, computer_name, checkout_path)
  on conflict (project, computer) do update set path = excluded.path;
end
$$;

-- Changes one setting of a language server, like timeoutMs
create function set_language_setting(language_id text, setting text, value jsonb)
returns void
language plpgsql
set search_path from current
as $$
begin
  update language set settings = jsonb_set(settings, array[setting], value), updated_at = now() where id = language_id;
  if not found then
    raise exception 'No language named %', language_id;
  end if;
end
$$;

-- Changes the preferences of a project, like tabSize and insertSpaces
create function set_project_preferences(project_name text, value jsonb)
returns void
language plpgsql
set search_path from current
as $$
begin
  update project set preferences = preferences || value where name = project_name;
  if not found then
    raise exception 'No project named %', project_name;
  end if;
end
$$;

-- -----------------------------------------------------------------------------
-- The roles - a user of the language servers, and an administrator of the lists
-- -----------------------------------------------------------------------------

-- Two group roles named after the schema, with no login. Each person gets a
-- login that is a member of one. The owner of the schema installs and upgrades.
do $$
declare
  scope constant text := current_schema();
  admin_name constant text := current_schema() || '_admin';
  role_name constant text := current_schema() || '_user';
  wanted text;
begin
  foreach wanted in array array[admin_name, role_name] loop
    if not exists (select 1 from pg_roles where rolname = wanted) then
      begin
        execute format('create role %I nologin', wanted);
      exception when insufficient_privilege then
        raise warning 'Role % was not created, this login may not create roles: grant your own roles what this file lists', wanted;
      end;
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = role_name) and exists (select 1 from pg_roles where rolname = admin_name) then
    execute format('grant usage on schema %I to %I', scope, role_name);
    execute format('grant select on checkout, language, platform_migrations, platform_repeatable, project, project_language to %I', role_name);
    execute format('grant select, insert, delete on running to %I', role_name);
    execute format('grant select, insert, update on session_default to %I', role_name);
    execute format('grant %I to %I', role_name, admin_name);
    execute format('grant insert, update, delete on checkout, language, project, project_language to %I', admin_name);
    execute format('revoke all on function %I.add_project(text, text[], text, text, text), %I.import_file(jsonb, text, text[]), %I.set_checkout(text, text, text), %I.set_language_setting(text, text, jsonb), %I.set_project_preferences(text, jsonb) from public', scope, scope, scope, scope, scope);
    execute format('grant execute on function %I.add_project(text, text[], text, text, text), %I.import_file(jsonb, text, text[]), %I.set_checkout(text, text, text), %I.set_language_setting(text, text, jsonb), %I.set_project_preferences(text, jsonb) to %I', scope, scope, scope, scope, scope, admin_name);
  end if;
end
$$;

insert into platform_migrations (version, name) values (1, 'initial_schema');
