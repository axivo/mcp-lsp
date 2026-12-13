/**
 * Tests of what the shared database is used for, with a store made up in the test
 *
 * The running servers, the last project, the answer cache, the notes and the
 * skills are kept by a `MemoryStore`, so the logic around them runs with no
 * database. The SQL is guarded by `test/migrations.test.ts`.
 *
 * @module test/server/store
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '../../dist/server/client.js';
import { Config } from '../../dist/server/config.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';
import { Settings } from '../../dist/server/settings.js';
import { Store } from '../../dist/server/store.js';
import { call, connect, getConfigFile, getRepository } from '../fixture/setup.ts';
import { MemoryStore } from '../fixture/store.ts';

/**
 * Builds a store serving the fixture language, with the fixture project at a path
 */
function getStore(path?: string): MemoryStore {
  return new MemoryStore(JSON.parse(readFileSync(getConfigFile(path ? { path } : {}), 'utf8')).servers);
}

/**
 * Runs tool calls in a fresh session on a store, starting the fixture project first
 */
async function session(store: MemoryStore, calls: [string, Record<string, unknown>][]): Promise<string[]> {
  const loaded = await store.loadServers();
  const config = Config.fromData(loaded.servers);
  const logger = new Logger(config);
  const client = new Client(config, logger, '', store.asStore());
  const peer = await connect(new Mcp(client, config, logger, 250, '', { missing: loaded.missing, store: store.asStore() }).createServer());
  try {
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const answers: string[] = [];
    for (const [tool, args] of calls) {
      answers.push((await call(peer, tool, { language_id: 'typescript', ...args })).content[0]?.text ?? '');
    }
    return answers;
  } finally {
    await client.shutdown();
    await peer.close();
  }
}

test('a started server is recorded with its project, another session server is left running', async () => {
  const store = getStore();
  store.running.push({ language: 'typescript', pid: process.pid, project: 'fixture', startedBy: 'mcp-lsp other' }, { language: 'typescript', pid: 999999, project: 'fixture', startedBy: 'mcp-lsp gone' });
  const config = Config.fromData(store.servers);
  const logger = new Logger(config);
  const client = new Client(config, logger, '', store.asStore());
  const peer = await connect(new Mcp(client, config, logger, 250, '', { missing: [], store: store.asStore() }).createServer());
  try {
    const started = await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const pid = JSON.parse(started.content[0]?.text ?? '{}').data.pid as number;
    assert.deepEqual(store.running.map((row) => row.pid).sort((a, b) => a - b), [process.pid, pid].sort((a, b) => a - b));
    assert.equal(await store.getDefault('typescript'), 'fixture');
    await call(peer, 'stop_server', { language_id: 'typescript' });
    assert.deepEqual(store.running.map((row) => row.pid), [process.pid]);
  } finally {
    await client.shutdown();
    await peer.close();
  }
});

test('start_server with no project starts the one this computer started last', async () => {
  const store = getStore();
  await store.setDefault('typescript', 'fixture');
  const config = Config.fromData(store.servers);
  const logger = new Logger(config);
  const client = new Client(config, logger, '', store.asStore());
  const peer = await connect(new Mcp(client, config, logger, 250, '', { missing: [], store: store.asStore() }).createServer());
  try {
    const started = await call(peer, 'start_server', { language_id: 'typescript' });
    assert.match(started.content[0]?.text ?? '', /'fixture' project/);
  } finally {
    await client.shutdown();
    await peer.close();
  }
});

test('update answers the schema version and reads the languages again', async () => {
  const store = getStore();
  const config = Config.fromData({});
  const logger = new Logger(config);
  const client = new Client(config, logger, '', store.asStore());
  const peer = await connect(new Mcp(client, config, logger, 250, '', { missing: ['elsewhere'], store: store.asStore() }).createServer());
  try {
    const text = (await call(peer, 'update', {})).content[0]?.text ?? '';
    assert.match(text, /^Schema is at version 4 of 4\.\nNothing to apply\./);
    assert.match(text, /Read 1 languages from the database: typescript\./);
    assert.deepEqual(config.getServers(), ['typescript']);
  } finally {
    await peer.close();
  }
});

test('graph answers are shared between sessions through the answer cache, with paths relative to the project', async () => {
  const store = getStore(getRepository());
  const impact = async () => (await session(store, [['get_impact', { symbol: 'greet' }]]))[0] ?? '';
  assert.match(await impact(), /, 0 of (\d+) answers from the cache$/);
  const second = await impact();
  const total = /of (\d+) answers/.exec(second)?.[1];
  assert.match(second, new RegExp(`, ${total} of ${total} answers from the cache$`));
  assert.ok([...store.answers.keys()].some((key) => key.includes('$ROOT/')), 'requests are kept with paths relative to the project');
});

test('a note is kept on its symbol and marked when the code changed or the symbol is gone', async () => {
  const repository = getRepository();
  const store = getStore(repository);
  const [saved, again, card, listed, other] = await session(store, [
    ['save_note', { body: 'Keep the greeting short, the banner cuts it.', kind: 'gotcha', symbol: 'greet' }],
    ['save_note', { body: 'Keep the greeting short, the banner cuts it.', kind: 'gotcha', symbol: 'greet' }],
    ['get_symbol', { symbol: 'greet' }],
    ['get_notes', { symbol: 'greet' }],
    ['save_note', { body: 'Greeter wraps greet for the class users.', kind: 'reason', symbol: 'Greeter' }]
  ]);
  assert.match(saved ?? '', /^Saved note #1, gotcha, on greet \(greet\.ts:1\)\.$/);
  assert.match(again ?? '', /already says this, nothing was saved\.$/);
  assert.match(card ?? '', /^Notes: 1 \(gotcha\), get_notes lists them\.$/m);
  assert.match(listed ?? '', /^1 note on greet \(greet\.ts\):\n#1 gotcha on greet \(greet\.ts\), saved \d{4}-\d{2}-\d{2} on [0-9a-f]{7,} by test-box: Keep the greeting short/);
  assert.match(other ?? '', /^Saved note #2, reason, on Greeter/);
  const source = join(repository, 'greet.ts');
  writeFileSync(source, readFileSync(source, 'utf8').replace('Hello, ${name}', 'Hi, ${name}').replace('class Greeter', 'class Welcomer'));
  const [project, replaced, withdrawn, after] = await session(store, [
    ['get_notes', {}],
    ['save_note', { body: 'The greeting is now Hi, still keep it short.', kind: 'gotcha', replaces: 1, symbol: 'greet' }],
    ['withdraw_note', { id: 1 }],
    ['get_notes', { file_path: source }]
  ]);
  assert.match(project ?? '', /^2 notes on project 'fixture', 1 changed, 1 orphaned:$/m);
  assert.match(project ?? '', /\[saved on [0-9a-f]{7,}, the code has changed since\]/);
  assert.match(project ?? '', /\[orphaned: Greeter is gone from greet\.ts\]/);
  assert.match(replaced ?? '', /, replacing #1\.$/);
  assert.equal(withdrawn, "Note #1 is not a note in force in project 'fixture'.");
  assert.match(after ?? '', /^2 notes on greet\.ts, 1 orphaned:$/m);
  assert.doesNotMatch(after ?? '', /#1 /);
});

test('notes say plainly that they need the shared database', async () => {
  const config = Config.fromData(getStore().servers);
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const peer = await connect(new Mcp(client, config, logger, 250, '').createServer());
  try {
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
    const answer = await call(peer, 'get_notes', { language_id: 'typescript' });
    assert.match(answer.content[0]?.text ?? '', /^Notes are kept in the shared database, and no settings file names one/);
  } finally {
    await client.shutdown();
    await peer.close();
  }
});

test('the skills of the store are served through the skills extension', async () => {
  const store = getStore();
  store.skills = [{ body: '# Code Graph', description: 'Pick the tool: where, what, who calls it', name: 'code-graph' }];
  const config = Config.fromData(store.servers);
  const logger = new Logger(config);
  const mcp = new Mcp(new Client(config, logger, '', store.asStore()), config, logger, 250, '', { missing: [], store: store.asStore() });
  await mcp.loadSkills();
  const peer = await connect(mcp.createServer());
  try {
    const answer = await peer.request('skills/list');
    const skills = (answer.result as { skills: { frontmatter: { description: string; name: string } }[] }).skills;
    assert.deepEqual(skills.map((skill) => skill.frontmatter), [{ description: 'Pick the tool: where, what, who calls it', name: 'code-graph' }]);
  } finally {
    await peer.close();
  }
});

test('a database that is not reachable is said plainly', async () => {
  const down = new Store(Settings.validate({ database: { port: 1, schema: 'lsp' } }));
  await assert.rejects(down.update(), /The database at 127\.0\.0\.1:1 is not reachable \(ECONNREFUSED\)/);
  await down.close();
});
