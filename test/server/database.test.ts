/**
 * Database tests against the database the settings file names, when there is one
 *
 * The tests read the same settings the server reads, `LSP_CONFIG_PATH` or
 * `~/.claude/lsp/config.json`, with `LSP_COMPUTER` and `LSP_DB_OPTIONS`, and
 * connect through the same Store code. They never run a migration and never
 * create or drop a schema, role or table: the database administrator installs
 * the schema with `update`. Every write happens inside one transaction that is
 * always rolled back, so the database is left as it was.
 *
 * With no settings file the tests skip with "no database configured". They
 * also skip, with the reason, when the database is not reachable or the schema
 * is not installed at the latest version yet.
 *
 * @module test/server/database
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import type { Sql, TransactionSql } from 'postgres';
import { Client } from '../../dist/server/client.js';
import { Config } from '../../dist/server/config.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';
import { Settings } from '../../dist/server/settings.js';
import { Store } from '../../dist/server/store.js';
import { call, connect, getConfigFile, getRepository } from '../fixture/setup.ts';

const folder = new URL('../../migrations/', import.meta.url);
const files = readdirSync(folder).sort();
const versioned = files.filter((file) => /^\d{4}_/.test(file)).map((file) => ({ name: file.slice(5, -4), version: Number(file.slice(0, 4)) }));
const latest = versioned.at(-1)?.version ?? 0;
const skillFile = readFileSync(new URL('R_001_skill.sql', folder));
const skillNames = [...skillFile.toString('utf8').matchAll(/^ {2}\('([a-z][a-z0-9-]*)', '/gm)].map((match) => match[1]);
const settings = Settings.load(process.env.LSP_CONFIG_PATH, process.env.LSP_COMPUTER);
const options = process.env.LSP_DB_OPTIONS;
const language = 'mcp-lsp-test';
const project = `mcp-lsp-test-${process.pid}`;

/**
 * Raised inside the test transaction so that it always rolls back
 */
class Rollback extends Error { }

/**
 * Opens a connection exactly as the server does, through the Store's own code
 *
 * @param {Store} store - Store of the configured settings
 * @returns {Sql} Connection with the schema first in the search path
 */
function open(store: Store): Sql {
  return (store as unknown as { connect: () => Sql }).connect();
}

/**
 * Tells why the live tests cannot run here, or false when they can
 *
 * @returns {Promise<string | false>} Reason to skip, or false
 */
async function getSkipReason(): Promise<string | false> {
  if (!settings) {
    return 'no database configured';
  }
  const database = settings.getDatabase();
  const sql = open(new Store(settings, options));
  try {
    const rows = await sql<{ max: number | null }[]>`select max(version) as max from platform_migrations`;
    const current = rows[0]?.max ?? 0;
    if (current < latest) {
      return `the ${database.schema} schema is at version ${current} of ${latest}, the database administrator runs update first`;
    }
    const skills = await sql<{ checksum: string }[]>`select checksum from platform_repeatable where name = 'skill'`;
    if (skills[0]?.checksum !== createHash('sha256').update(skillFile).digest('hex')) {
      return `the skills in the ${database.schema} schema are not the ones of this release, the database administrator runs update first`;
    }
    return false;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === '42P01') {
      return `the ${database.schema} schema is not installed yet, the database administrator runs update first`;
    }
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'CONNECT_TIMEOUT' || code === 'EHOSTUNREACH') {
      return `the database at ${database.host}:${database.port} is not reachable (${code})`;
    }
    return `the database could not be read: ${error instanceof Error ? error.message : error}`;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/**
 * Runs work through a Store whose queries all go to one transaction that is rolled back
 *
 * The store keeps its connection in a private `pool`. The test sets it to the
 * transaction, so every Store method runs its own queries unchanged, and a
 * method that starts its own transaction gets a savepoint inside this one.
 *
 * @param {(store: Store, tx: TransactionSql) => Promise<void>} work - Work to run
 * @returns {Promise<void>}
 */
async function inRollback(work: (store: Store, tx: TransactionSql) => Promise<void>): Promise<void> {
  const store = new Store(settings as Settings, options);
  const sql = open(store);
  try {
    await sql.begin(async (tx) => {
      const pool = Object.assign((...args: unknown[]) => (tx as unknown as (...rest: unknown[]) => unknown)(...args), tx, { begin: tx.savepoint.bind(tx) });
      (store as unknown as { pool: unknown }).pool = pool;
      await work(store, tx);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) {
      throw error;
    }
  } finally {
    (store as unknown as { pool: unknown }).pool = undefined;
    await sql.end({ timeout: 5 });
  }
}

/**
 * Tells whether the configured login may run a function or write a table
 *
 * @param {TransactionSql} tx - Transaction
 * @param {string} check - `function` or `table`
 * @param {string} name - Function signature or table name
 * @param {string} privilege - Privilege, like `execute` or `insert`
 * @returns {Promise<boolean>} True when it may
 */
async function may(tx: TransactionSql, check: 'function' | 'table', name: string, privilege: string): Promise<boolean> {
  const rows = check === 'function'
    ? await tx<{ allowed: boolean }[]>`select has_function_privilege(current_user, ${name}, ${privilege}) as allowed`
    : await tx<{ allowed: boolean }[]>`select has_table_privilege(current_user, ${name}, ${privilege}) as allowed`;
  return rows[0]?.allowed === true;
}

/**
 * Imports the fixture lsp.json, under its own language and project names, inside the transaction
 *
 * @param {TestContext} t - Test, skipped when the login may not import
 * @param {TransactionSql} tx - Transaction
 * @param {string} path - Checkout of the fixture project
 * @returns {Promise<{ kind: string; name: string; state: string }[] | undefined>} Imported rows, or undefined when skipped
 */
async function importFixture(t: TestContext, tx: TransactionSql, path: string): Promise<{ kind: string; name: string; state: string }[] | undefined> {
  if (!await may(tx, 'function', 'import_file(jsonb, text, text[])', 'execute')) {
    t.skip('the configured login may not import projects, which needs the owner of the schema or its admin role');
    return undefined;
  }
  const lsp = JSON.parse(readFileSync(getConfigFile({ path }), 'utf8'));
  const server = lsp.servers.typescript;
  server.projects = [{ name: project, path }, { name: `${project}-elsewhere`, path: '/nowhere/on/this/computer' }];
  const rows = await tx<{ kind: string; name: string; state: string }[]>`
    select * from import_file(${tx.json({ servers: { [language]: server } })}, ${(settings as Settings).getComputer().name}, ${[`${project}-elsewhere`]})
  `;
  return rows.map((row) => ({ kind: row.kind, name: row.name, state: row.state }));
}

/**
 * Starts one MCP session on the store and runs tool calls on the test project
 *
 * @param {Store} store - Store, its queries in the test transaction
 * @param {[string, Record<string, unknown>][]} calls - Tool names and arguments
 * @returns {Promise<string[]>} Text of each answer
 */
async function session(store: Store, calls: [string, Record<string, unknown>][]): Promise<string[]> {
  const loaded = await store.loadServers();
  const config = Config.fromData(loaded.servers);
  const logger = new Logger(config);
  const client = new Client(config, logger, '', store);
  const peer = await connect(new Mcp(client, config, logger, 250, '', { missing: loaded.missing, store }).createServer());
  try {
    await call(peer, 'start_server', { language_id: language, project });
    const answers: string[] = [];
    for (const [tool, args] of calls) {
      answers.push((await call(peer, tool, { language_id: language, ...args })).content[0]?.text ?? '');
    }
    return answers;
  } finally {
    await client.shutdown();
    await peer.close();
  }
}

const skip = await getSkipReason();

describe('database', { skip }, () => {
  it('has every bundled migration recorded', async () => {
    const store = new Store(settings as Settings, options);
    const sql = open(store);
    try {
      const rows = await sql<{ name: string; version: number }[]>`select version, name from platform_migrations order by version`;
      assert.deepEqual(rows.map((row) => ({ name: row.name, version: row.version })), versioned);
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  it('gives the user and admin roles their grants', async (t) => {
    const schema = (settings as Settings).getDatabase().schema;
    const sql = open(new Store(settings as Settings, options));
    try {
      const roles = await sql<{ rolname: string }[]>`select rolname from pg_roles where rolname in (${`${schema}_admin`}, ${`${schema}_user`}) order by rolname`;
      if (roles.length !== 2) {
        t.skip(`the ${schema}_user and ${schema}_admin roles are not in this database, its administrator manages the grants`);
        return;
      }
      const has = async (role: string, check: 'function' | 'table', name: string, privilege: string) => {
        const rows = check === 'function'
          ? await sql<{ allowed: boolean }[]>`select has_function_privilege(${role}, ${`${schema}.${name}`}, ${privilege}) as allowed`
          : await sql<{ allowed: boolean }[]>`select has_table_privilege(${role}, ${`${schema}.${name}`}, ${privilege}) as allowed`;
        return rows[0]?.allowed;
      };
      const user = `${schema}_user`;
      const admin = `${schema}_admin`;
      assert.equal(await has(user, 'table', 'project', 'select'), true);
      assert.equal(await has(user, 'table', 'project', 'insert'), false);
      assert.equal(await has(user, 'table', 'note', 'insert'), true);
      assert.equal(await has(user, 'table', 'note', 'delete'), false);
      assert.equal(await has(user, 'table', 'answer_cache', 'insert'), true);
      assert.equal(await has(user, 'table', 'skill', 'select'), true);
      assert.equal(await has(user, 'function', 'add_project(text, text[], text, text, text)', 'execute'), false);
      assert.equal(await has(admin, 'function', 'add_project(text, text[], text, text, text)', 'execute'), true);
      assert.equal(await has(admin, 'function', 'import_file(jsonb, text, text[])', 'execute'), true);
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  it('serves the bundled skills from the skill table', async () => {
    const store = new Store(settings as Settings, options);
    try {
      assert.deepEqual((await store.loadSkills()).map((row) => row.name), skillNames);
      const loaded = await store.loadServers();
      const config = Config.fromData(loaded.servers);
      const logger = new Logger(config);
      const mcp = new Mcp(new Client(config, logger, '', store), config, logger, 250, '', { missing: loaded.missing, store });
      await mcp.loadSkills();
      const peer = await connect(mcp.createServer());
      try {
        const answer = await peer.request('skills/list');
        const skills = (answer.result as { skills: { frontmatter: { name: string } }[] }).skills;
        assert.deepEqual(skills.map((skill) => skill.frontmatter.name).sort(), skillNames);
      } finally {
        await peer.close();
      }
    } finally {
      await store.close();
    }
  });

  it('imports a file and reads servers with this computer checkouts', async (t) => {
    await inRollback(async (store, tx) => {
      const imported = await importFixture(t, tx, getRepository());
      if (!imported) {
        return;
      }
      assert.deepEqual(imported.filter((row) => row.name !== language), [
        { kind: 'project', name: project, state: 'imported' },
        { kind: 'checkout', name: project, state: 'imported' },
        { kind: 'project', name: `${project}-elsewhere`, state: 'imported' },
        { kind: 'checkout', name: `${project}-elsewhere`, state: 'skipped' }
      ]);
      const loaded = await store.loadServers();
      assert.deepEqual(Config.fromData(loaded.servers).getServerConfig(language).projects.map((row) => row.name), [project]);
      assert.ok(loaded.missing.includes(`${project}-elsewhere`));
    });
  });

  it('carries project preferences set through the admin function into the configuration', async (t) => {
    await inRollback(async (store, tx) => {
      if (!await importFixture(t, tx, getRepository())) {
        return;
      }
      await tx`select set_project_preferences(${project}, ${tx.json({ insertSpaces: false, tabSize: 4 })})`;
      const loaded = await store.loadServers();
      const fixture = Config.fromData(loaded.servers).getServerConfig(language).projects.find((row) => row.name === project);
      assert.deepEqual(fixture?.preferences, { insertSpaces: false, tabSize: 4 });
    });
  });

  it('records running servers and the last project, and leaves another session server alone', async (t) => {
    await inRollback(async (store, tx) => {
      if (!await importFixture(t, tx, getRepository())) {
        return;
      }
      const computer = (settings as Settings).getComputer().name;
      await tx`insert into running (computer, pid, language, project, started_by) select ${computer}, ${process.pid}, ${language}, id, 'mcp-lsp other' from project where name = ${project}`;
      const loaded = await store.loadServers();
      const config = Config.fromData(loaded.servers);
      const logger = new Logger(config);
      const client = new Client(config, logger, '', store);
      const peer = await connect(new Mcp(client, config, logger, 250, '', { missing: loaded.missing, store }).createServer());
      try {
        const started = await call(peer, 'start_server', { language_id: language, project });
        const pid = JSON.parse(started.content[0]?.text ?? '{}').data.pid as number;
        assert.deepEqual((await store.getRunning(language)).map((row) => row.pid).sort((a, b) => a - b), [process.pid, pid].sort((a, b) => a - b));
        assert.equal(await store.getDefault(language), project);
        await call(peer, 'stop_server', { language_id: language });
        assert.deepEqual((await store.getRunning(language)).map((row) => row.pid), [process.pid]);
      } finally {
        await client.shutdown();
        await peer.close();
      }
    });
  });

  it('shares graph answers between sessions through the answer cache', async (t) => {
    await inRollback(async (store, tx) => {
      if (!await importFixture(t, tx, getRepository())) {
        return;
      }
      const [first] = await session(store, [['get_impact', { symbol: 'greet' }]]);
      assert.match(first ?? '', /, 0 of (\d+) answers from the cache$/);
      const [second] = await session(store, [['get_impact', { symbol: 'greet' }]]);
      const total = /of (\d+) answers/.exec(second ?? '')?.[1];
      assert.match(second ?? '', new RegExp(`, ${total} of ${total} answers from the cache$`));
      const rows = await tx<{ count: number }[]>`select count(*)::int as count from answer_cache where project = (select id from project where name = ${project}) and request like '%$ROOT/%'`;
      assert.ok((rows[0]?.count ?? 0) > 0, 'requests are kept with paths relative to the project');
    });
  });

  it('keeps notes on symbols and tells when the code changed or the symbol is gone', async (t) => {
    await inRollback(async (store, tx) => {
      const repository = getRepository();
      if (!await importFixture(t, tx, repository)) {
        return;
      }
      const [user] = await tx<{ current_user: string }[]>`select current_user`;
      const computer = (settings as Settings).getComputer().name;
      const [saved, again, card, listed, other] = await session(store, [
        ['save_note', { body: 'Keep the greeting short, the banner cuts it.', kind: 'gotcha', symbol: 'greet' }],
        ['save_note', { body: 'Keep the greeting short, the banner cuts it.', kind: 'gotcha', symbol: 'greet' }],
        ['get_symbol', { symbol: 'greet' }],
        ['get_notes', { symbol: 'greet' }],
        ['save_note', { body: 'Greeter wraps greet for the class users.', kind: 'reason', symbol: 'Greeter' }]
      ]);
      assert.match(saved ?? '', /^Saved note #(\d+), gotcha, on greet \(greet\.ts:1\)\.$/);
      assert.match(again ?? '', /already says this, nothing was saved\.$/);
      assert.match(card ?? '', /^Notes: 1 \(gotcha\), get_notes lists them\.$/m);
      assert.ok((listed ?? '').includes(` by ${computer} as ${user?.current_user}: Keep the greeting short`), listed);
      assert.match(other ?? '', /^Saved note #\d+, reason, on Greeter/);
      const first = Number(/#(\d+)/.exec(saved ?? '')?.[1]);
      const source = join(repository, 'greet.ts');
      writeFileSync(source, readFileSync(source, 'utf8').replace('Hello, ${name}', 'Hi, ${name}').replace('class Greeter', 'class Welcomer'));
      const [all, replaced, withdrawn, after] = await session(store, [
        ['get_notes', {}],
        ['save_note', { body: 'The greeting is now Hi, still keep it short.', kind: 'gotcha', replaces: first, symbol: 'greet' }],
        ['withdraw_note', { id: first }],
        ['get_notes', { file_path: source }]
      ]);
      assert.match(all ?? '', new RegExp(`^2 notes on project '${project}', 1 changed, 1 orphaned:$`, 'm'));
      assert.match(all ?? '', /\[saved on [0-9a-f]{7,}, the code has changed since\]/);
      assert.match(all ?? '', /\[orphaned: Greeter is gone from greet\.ts\]/);
      assert.match(replaced ?? '', new RegExp(`, replacing #${first}\\.$`));
      assert.equal(withdrawn, `Note #${first} is not a note in force in project '${project}'.`);
      assert.match(after ?? '', /^2 notes on greet\.ts, 1 orphaned:$/m);
      assert.doesNotMatch(after ?? '', new RegExp(`#${first} `));
    });
  });

  it('leaves the database as it was', async () => {
    const sql = open(new Store(settings as Settings, options));
    try {
      const rows = await sql<{ count: number }[]>`select count(*)::int as count from project where name like ${`${project}%`}`;
      assert.equal(rows[0]?.count, 0);
      const languages = await sql<{ count: number }[]>`select count(*)::int as count from language where id = ${language}`;
      assert.equal(languages[0]?.count, 0);
    } finally {
      await sql.end({ timeout: 5 });
    }
  });
});
