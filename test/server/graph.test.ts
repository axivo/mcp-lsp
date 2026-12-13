/**
 * Tests of the graph tools against the stand-in language server, on a git copy of the fixture project
 *
 * @module test/graph
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '../../dist/server/client.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';
import { call, connect, getConfig, getRepository } from '../fixture/setup.ts';

describe('graph tools', () => {
  const repository = getRepository();
  const config = getConfig({ path: repository });
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const mcp = new Mcp(client, config, logger, 250, '');
  let peer: Awaited<ReturnType<typeof connect>>;
  const ask = async (name: string, args: Record<string, unknown>) => (await call(peer, name, { language_id: 'typescript', ...args })).content[0]?.text ?? '';

  before(async () => {
    peer = await connect(mcp.createServer());
    await call(peer, 'start_server', { language_id: 'typescript', project: 'fixture' });
  });

  after(async () => {
    await client.stopServer('fixture');
    await peer.close();
  });

  it('find_symbol answers the exact name, and a typo with near names labelled as near', async () => {
    assert.match(await ask('find_symbol', { query: 'greet' }), /^'greet' names 1 symbol:\ngreet\.ts:1: export function greet/);
    const typo = await ask('find_symbol', { query: 'gret' });
    assert.match(typo, /^No symbol is named 'gret'\.\nNear names, not the name asked for:\ngreet\.ts:1: .*\(function greet\), near: 1 letter differs$/m);
    assert.match(typo, /^Checked: workspace symbols for 'gret' and 'gre' in project 'fixture'/m);
  });

  it('get_symbol answers one card with code, docs, calls and counts', async () => {
    const card = await ask('get_symbol', { file_path: join(repository, 'index.ts'), symbol: 'welcome' });
    assert.match(card, /^welcome at index\.ts:5-7\n5: export function welcome\(name: string\): string \{\n6:   return greet\(name\);\n7: \}$/m);
    assert.match(card, /^Docs:\n`welcome`/m);
    assert.match(card, /^Calls 1 in the project: greet \(greet\.ts:1\)\.$/m);
    assert.match(card, /^Called from 1 place in 1 file, get_impact lists them\.$/m);
  });

  it('get_symbol lists the matches of an ambiguous name', async () => {
    assert.match(await ask('get_symbol', { symbol: 'welcome' }), /^'welcome' names 2 symbols, pass the file of the one you mean as `file_path`/);
  });

  it('get_impact walks callers by level, names weak links, and caches on a clean commit', async () => {
    const first = await ask('get_impact', { symbol: 'greet' });
    assert.match(first, /^Level 1, 2 calls:\nindex\.ts:6: return greet\(name\); \(in welcome, calls greet\)$/m);
    assert.match(first, /^Level 2, 1 call:\ngreet\.spec\.ts:4: return welcome\('test'\); \(in checkWelcome, calls welcome\)$/m);
    assert.match(first, /^Also referenced, not as a call \(weak: a reference, not a call\), \d+:$/m);
    assert.match(first, /^index\.ts:1: import \{ greet \} from '\.\/greet\.js';$/m);
    assert.match(first, /, commit [0-9a-f]{7}, \d+ of \d+ answers from the cache$/);
    const total = /of (\d+) answers/.exec(first)?.[1];
    assert.match(await ask('get_impact', { symbol: 'greet' }), new RegExp(`, ${total} of ${total} answers from the cache$`));
  });

  it('get_tests finds the test that reaches a symbol and names the folder the patterns leave out', async () => {
    const answer = await ask('get_tests', { symbol: 'greet' });
    assert.match(answer, /^1 test place reaches greet:\ngreet\.spec\.ts:4: return welcome\('test'\); \(in checkWelcome, 2 calls away\)$/m);
    assert.match(answer, /the project's file patterns leave out tests\/, so tests there were not opened/);
  });

  it('get_trace shows the shortest path, and says when there is none', async () => {
    const path = await ask('get_trace', { from: 'checkWelcome', to: 'greet' });
    assert.match(path, /^checkWelcome reaches greet in 2 calls:\n1\. checkWelcome \(greet\.spec\.ts:3\)\n2\. welcome \(index\.ts:5\), called at greet\.spec\.ts:4: .*\n3\. greet \(greet\.ts:1\), called at index\.ts:6: return greet\(name\);$/m);
    assert.match(await ask('get_trace', { from: 'greet', to: 'checkWelcome' }), /^greet does not reach checkWelcome within 4 calls\.\n.*weak: absence of a path is not proof/);
  });

  it('get_overview describes each file and which file imports which', async () => {
    const overview = await ask('get_overview', {});
    assert.match(overview, /^Project 'fixture', 5 files, \d+ lines in the 5 described:$/m);
    assert.match(overview, /^index\.ts \(8 lines\): fixture, welcome$/m);
    assert.match(overview, /^Imports between files:\ngreet\.spec\.ts imports index\.ts\nindex\.ts imports greet\.ts\npolite\.ts imports greet\.ts\nwith space #1\/util\.ts imports greet\.ts$/m);
  });

  it('get_hotspots counts importers and references, with no scores', async () => {
    const hotspots = await ask('get_hotspots', {});
    assert.match(hotspots, /^greet\.ts: imported by 3 files$/m);
    assert.match(hotspots, /^greet\.ts:1: greet, \d+ references in 4 files$/m);
  });

  it('get_changes lists changed symbols with their callers, and new files, and stops caching on a dirty tree', async () => {
    const file = join(repository, 'greet.ts');
    writeFileSync(file, readFileSync(file, 'utf8').replace('`Hello, ${name}`', '`Hi, ${name}`'));
    writeFileSync(join(repository, 'extra.ts'), 'export function extra(): string {\n  return greet(\'x\');\n}\n');
    try {
      const changes = await ask('get_changes', {});
      assert.match(changes, /^Changes against 'main' \(merge base [0-9a-f]{7}\) touch 2 files and 2 symbols:$/m);
      assert.match(changes, /^greet\.ts: greet \(2 callers in 2 files\)$/m);
      assert.match(changes, /^extra\.ts: extra \(0 callers in 0 files\)$/m);
      assert.match(changes, /with uncommitted changes, not cached/);
    } finally {
      execFileSync('git', ['checkout', '-q', '--', 'greet.ts'], { cwd: repository });
      execFileSync('rm', ['-f', join(repository, 'extra.ts')]);
    }
  });

  it('get_changes says when a base is unknown', async () => {
    assert.match(await ask('get_changes', { base: 'no-such-branch' }), /^No merge base between 'no-such-branch' and HEAD/);
  });

  it('reports each step of a walk as progress when the client sends a progress token', async () => {
    const before = peer.notifications.length;
    await peer.request('tools/call', { _meta: { progressToken: 'walk-1' }, arguments: { depth: 2, language_id: 'typescript', symbol: 'greet' }, name: 'get_impact' });
    const progress = peer.notifications.slice(before).filter((message) => message.method === 'notifications/progress').map((message) => message.params as { message: string; progress: number; progressToken: string; total?: number });
    assert.ok(progress.length > 0, 'at least one progress notification');
    assert.ok(progress.every((step) => step.progressToken === 'walk-1' && step.progress >= 1 && typeof step.message === 'string'));
    assert.match(progress[0]?.message ?? '', /^level 1: callers of greet$/);
  });

  it('sends no progress when the client sends no token', async () => {
    const before = peer.notifications.length;
    await ask('get_impact', { symbol: 'greet' });
    assert.equal(peer.notifications.slice(before).filter((message) => message.method === 'notifications/progress').length, 0);
  });

});
