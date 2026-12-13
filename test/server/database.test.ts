/**
 * Database tests: the migration's shape always, the schema against a live Postgres when one is given
 *
 * Set LSP_TEST_DATABASE_PORT, and LSP_TEST_DATABASE_PASSWORD when it is not
 * `postgres`, to run the live tests. They make a throwaway schema and its
 * roles, and drop both at the end.
 *
 * @module test/server/database
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import postgres from 'postgres';
import { Client } from '../../dist/server/client.js';
import { Config } from '../../dist/server/config.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';
import { Settings } from '../../dist/server/settings.js';
import { Store } from '../../dist/server/store.js';
import { call, connect, getConfigFile, getRepository } from '../fixture/setup.ts';

const migration = readFileSync(new URL('../../migrations/0001_initial_schema.sql', import.meta.url), 'utf8');
const migrations = ['0001_initial_schema', '0002_answer_cache'].map((name) => readFileSync(new URL(`../../migrations/${name}.sql`, import.meta.url), 'utf8'));
const port = Number(process.env.LSP_TEST_DATABASE_PORT ?? 0);
const password = process.env.LSP_TEST_DATABASE_PASSWORD ?? 'postgres';
const schema = `lsp_test_${process.pid}`;

describe('migrations', () => {
  it('creates each table once and grants it', () => {
    const tables = [...migrations.join('\n').matchAll(/^create table (?:if not exists )?(\w+)/gm)].map((match) => match[1]);
    assert.equal(new Set(tables).size, tables.length);
    for (const table of tables) {
      assert.match(migrations.join('\n'), new RegExp(`'grant [a-z, ]+ on [^']*\\b${table}\\b[^']* to %I'`), `${table} is granted`);
    }
  });

  it('pins the search path of every function, so it works from any login', () => {
    const functions = migration.split(/^create function /m).slice(1);
    assert.equal(functions.length, 5);
    for (const body of functions) {
      assert.match(body, /\nset search_path from current\n/, body.slice(0, 40));
    }
  });

  it('records its version last', () => {
    assert.match(migrations[0]?.trim() ?? '', /insert into platform_migrations \(version, name\) values \(1, 'initial_schema'\);$/);
    assert.match(migrations[1]?.trim() ?? '', /insert into platform_migrations \(version, name\) values \(2, 'answer_cache'\);$/);
  });
});

describe('database', { skip: port ? false : 'set LSP_TEST_DATABASE_PORT to run against a live Postgres' }, () => {
  const settings = Settings.validate({ computer: { name: 'test-box' }, database: { password, port, schema } });
  const store = new Store(settings);
  const admin = postgres({ host: '127.0.0.1', max: 1, onnotice: () => { }, password, port, username: 'postgres' });
  const file = getConfigFile();
  const lsp = JSON.parse(readFileSync(file, 'utf8'));
  lsp.servers.typescript.projects.push({ name: 'elsewhere', path: '/nowhere/on/this/computer' });
  const twoProjects = file.replace(/lsp\.json$/, 'two.json');

  before(async () => {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(twoProjects, JSON.stringify(lsp));
  });

  after(async () => {
    await store.close();
    await admin.unsafe(`drop schema if exists "${schema}" cascade`);
    for (const role of [`${schema}_admin`, `${schema}_user`]) {
      await admin.unsafe(`drop owned by "${role}"`).catch(() => undefined);
      await admin.unsafe(`drop role if exists "${role}"`);
    }
    await admin.end();
  });

  it('builds the schema and imports a file', async () => {
    const result = await store.update(twoProjects);
    assert.deepEqual(result.applied, [{ name: 'initial_schema', version: 1 }, { name: 'answer_cache', version: 2 }]);
    assert.equal(result.currentVersion, 2);
    assert.deepEqual(result.imported, [
      { kind: 'language', name: 'typescript', state: 'imported' },
      { kind: 'project', name: 'fixture', state: 'imported' },
      { kind: 'checkout', name: 'fixture', state: 'imported' },
      { kind: 'project', name: 'elsewhere', state: 'imported' },
      { kind: 'checkout', name: 'elsewhere', state: 'skipped' }
    ]);
  });

  it('applies nothing and keeps rows on a second update', async () => {
    const result = await store.update(twoProjects);
    assert.deepEqual(result.applied, []);
    assert.ok(result.imported.every((row) => row.state !== 'imported'));
  });

  it('reads servers with this computer checkouts and names the missing ones', async () => {
    const loaded = await store.loadServers();
    const config = Config.fromData(loaded.servers);
    assert.deepEqual(config.getServerConfig('typescript').projects.map((project) => project.name), ['fixture']);
    assert.deepEqual(loaded.missing, ['elsewhere']);
  });

  it('creates the user and admin roles with their grants', async () => {
    const rows = await admin<{ rolname: string }[]>`select rolname from pg_roles where rolname in (${`${schema}_admin`}, ${`${schema}_user`}) order by rolname`;
    assert.deepEqual(rows.map((row) => row.rolname), [`${schema}_admin`, `${schema}_user`]);
    const user = await admin<{ allowed: boolean }[]>`select has_table_privilege(${`${schema}_user`}, ${`${schema}.project`}, 'insert') as allowed`;
    assert.equal(user[0]?.allowed, false);
    const adminRole = await admin<{ allowed: boolean }[]>`select has_function_privilege(${`${schema}_admin`}, ${`${schema}.add_project(text, text[], text, text, text)`}, 'execute') as allowed`;
    assert.equal(adminRole[0]?.allowed, true);
    const userRole = await admin<{ allowed: boolean }[]>`select has_function_privilege(${`${schema}_user`}, ${`${schema}.add_project(text, text[], text, text, text)`}, 'execute') as allowed`;
    assert.equal(userRole[0]?.allowed, false);
  });

  it('records running servers and the last project, and leaves another session server alone', async () => {
    const loaded = await store.loadServers();
    const config = Config.fromData(loaded.servers);
    const logger = new Logger(config);
    const client = new Client(config, logger, '', store);
    await admin.unsafe(`insert into "${schema}".running (computer, pid, language, project, started_by) select 'test-box', ${process.pid}, 'typescript', id, 'mcp-lsp other' from "${schema}".project where name = 'fixture'`);
    await admin.unsafe(`insert into "${schema}".running (computer, pid, language, project, started_by) select 'test-box', 999999, 'typescript', id, 'mcp-lsp gone' from "${schema}".project where name = 'fixture'`);
    const mcp = new Mcp(client, config, logger, 250, '', { missing: loaded.missing, store });
    const peer = await connect(mcp.createServer());
    try {
      const started = await call(peer, 'start_server', { language_id: 'typescript' });
      const pid = JSON.parse(started.content[0]?.text ?? '{}').data.pid as number;
      const running = await store.getRunning('typescript');
      assert.deepEqual(running.map((row) => row.pid).sort((a, b) => a - b), [process.pid, pid].sort((a, b) => a - b));
      assert.equal(await store.getDefault('typescript'), 'fixture');
      await call(peer, 'stop_server', { language_id: 'typescript' });
      assert.deepEqual((await store.getRunning('typescript')).map((row) => row.pid), [process.pid]);
    } finally {
      await client.shutdown();
      await peer.close();
    }
  });

  it('answers update through the tool and reads the database again', async () => {
    const loaded = await store.loadServers();
    const config = Config.fromData({});
    const logger = new Logger(config);
    const client = new Client(config, logger, '', store);
    const mcp = new Mcp(client, config, logger, 250, '', { file: twoProjects, missing: [], store });
    const peer = await connect(mcp.createServer());
    try {
      const answer = await call(peer, 'update', {});
      const text = answer.content[0]?.text ?? '';
      assert.match(text, /^Schema is at version 2 of 2\.\nNothing to apply\./);
      assert.match(text, /Read 1 languages from the database: typescript\./);
      assert.match(text, /No checkout on this computer for: elsewhere\./);
      assert.deepEqual(config.getServers(), Object.keys(loaded.servers));
    } finally {
      await peer.close();
    }
  });

  it('lets the admin role add a project and a checkout through the admin functions', async () => {
    const asAdmin = new Store(settings, `-c role=${schema}_admin`);
    const asUser = new Store(settings, `-c role=${schema}_user`);
    try {
      await admin.unsafe(`set role "${schema}_admin"; select "${schema}".add_project('extra', array['typescript']); select "${schema}".set_checkout('extra', 'test-box', '/tmp'); reset role`);
      const loaded = await asUser.loadServers();
      const projects = (loaded.servers.typescript as { projects: { name: string }[] }).projects.map((project) => project.name);
      assert.deepEqual(projects, ['extra', 'fixture']);
      await assert.rejects(admin.unsafe(`set role "${schema}_user"; select "${schema}".add_project('nope', array['typescript'])`), /permission denied/);
      await admin.unsafe('reset role');
      await assert.rejects(asUser.update(), /needs the owner of the schema/);
      await asAdmin.close();
    } finally {
      await asUser.close();
      await admin.unsafe('reset role');
    }
  });

  it('carries project preferences set by an admin into the configuration', async () => {
    await admin.unsafe(`select "${schema}".set_project_preferences('fixture', '{"insertSpaces": false, "tabSize": 4}'::jsonb)`);
    const loaded = await store.loadServers();
    const fixture = Config.fromData(loaded.servers).getServerConfig('typescript').projects.find((project) => project.name === 'fixture');
    assert.deepEqual(fixture?.preferences, { insertSpaces: false, tabSize: 4 });
  });

  it('shares graph answers between sessions through the answer cache', async () => {
    const repository = getRepository();
    const shared = JSON.parse(readFileSync(file, 'utf8'));
    shared.servers.typescript.projects = [{ name: 'cached', path: repository }];
    const sharedFile = file.replace(/lsp\.json$/, 'shared.json');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(sharedFile, JSON.stringify(shared));
    await store.update(sharedFile);
    const impact = async () => {
      const loaded = await store.loadServers();
      const config = Config.fromData(loaded.servers);
      const logger = new Logger(config);
      const client = new Client(config, logger, '', store);
      const peer = await connect(new Mcp(client, config, logger, 250, '', { missing: loaded.missing, store }).createServer());
      try {
        await call(peer, 'start_server', { language_id: 'typescript', project: 'cached' });
        return (await call(peer, 'get_impact', { language_id: 'typescript', symbol: 'greet' })).content[0]?.text ?? '';
      } finally {
        await client.shutdown();
        await peer.close();
      }
    };
    assert.match(await impact(), /, 0 of (\d+) answers from the cache$/);
    const second = await impact();
    const total = /of (\d+) answers/.exec(second)?.[1];
    assert.match(second, new RegExp(`, ${total} of ${total} answers from the cache$`));
    const rows = await admin.unsafe(`select count(*)::int as count from "${schema}".answer_cache where request like '%$ROOT/%'`);
    assert.ok((rows[0]?.count ?? 0) > 0, 'requests are kept with paths relative to the project');
  });

  it('says plainly when the database is not reachable', async () => {
    const down = new Store(Settings.validate({ database: { port: 1, schema } }));
    await assert.rejects(down.update(), /The database at 127\.0\.0\.1:1 is not reachable \(ECONNREFUSED\)/);
  });
});
