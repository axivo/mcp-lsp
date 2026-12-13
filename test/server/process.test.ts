/**
 * Tests of starting and stopping a language server: only the processes this server started are touched
 *
 * @module test/process
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '../../dist/server/client.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';
import { call, connect, getConfig, project } from '../fixture/setup.ts';

/**
 * Tells whether a process is still running
 */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('starting a server leaves alone another process that runs the same command', async () => {
  const decoy = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], { stdio: 'ignore' });
  const config = getConfig();
  const client = new Client(config, new Logger(config), '');
  try {
    const answer = await client.startServer('typescript', 'fixture');
    const pid = (answer.data as { pid: number }).pid;
    assert.ok(isRunning(pid));
    assert.ok(decoy.pid && isRunning(decoy.pid), 'the other process was stopped');
    assert.ok(isRunning(process.pid));
    await client.stopServer('fixture');
    assert.equal(isRunning(pid), false);
    assert.ok(decoy.pid && isRunning(decoy.pid), 'stopping the server stopped the other process');
  } finally {
    decoy.kill('SIGKILL');
    await once(decoy, 'exit');
  }
});

test('a started server keeps running past the time limit of its start', async () => {
  const config = getConfig({ timeoutMs: 1500 });
  const client = new Client(config, new Logger(config), '');
  const answer = await client.startServer('typescript', 'fixture');
  const pid = (answer.data as { pid: number }).pid;
  try {
    await new Promise((done) => setTimeout(done, 2500));
    assert.ok(isRunning(pid), 'the server was killed when the start time limit passed');
    assert.equal(client.isServerRunning('typescript'), true);
  } finally {
    await client.stopServer('fixture');
  }
});

test('stopping a server that ignores SIGTERM ends it with SIGKILL', async () => {
  const config = getConfig({ env: { FIXTURE_STUBBORN: '1' }, shutdownGracePeriodMs: 200 });
  const client = new Client(config, new Logger(config), '');
  const answer = await client.startServer('typescript', 'fixture');
  const pid = (answer.data as { pid: number }).pid;
  const started = Date.now();
  await client.stopServer('fixture');
  assert.equal(isRunning(pid), false);
  assert.ok(Date.now() - started < 5000, 'the stop waited without a limit');
  assert.equal(client.isServerRunning('typescript'), false);
});

test('stopping a server that exits on its own sends no signal', async () => {
  const config = getConfig({ shutdownGracePeriodMs: 2000 });
  const client = new Client(config, new Logger(config), '');
  await client.startServer('typescript', 'fixture');
  const child = (client as unknown as { connections: Map<string, { process: { signalCode: string | null; exitCode: number | null } }> }).connections.get('fixture')?.process;
  await client.stopServer('fixture');
  assert.equal(child?.exitCode, 0);
  assert.equal(child?.signalCode, null);
});

test('a server that writes more to stderr than a pipe holds still starts, and its pipes close on stop', async () => {
  const config = getConfig({ env: { FIXTURE_NOISY: '1' } });
  const client = new Client(config, new Logger(config), '');
  const answer = await client.startServer('typescript', 'fixture');
  assert.match(answer.content[0]?.text ?? '', /Successfully started/);
  const child = (client as unknown as { connections: Map<string, { process: { stderr: { destroyed: boolean } } }> }).connections.get('fixture')?.process;
  await client.stopServer('fixture');
  assert.equal(child?.stderr.destroyed, true);
});

test('a server that exits while starting is named with what it wrote, and the tools then say none is running', async () => {
  const config = getConfig({ env: { FIXTURE_FAIL: 'The TypeScript of the workspace (TypeScript 7.0.2) provides no tsserver.js' } });
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const peer = await connect(new Mcp(client, config, logger, 250, '').createServer());
  try {
    const started = await client.startServer('typescript', 'fixture');
    const text = started.content[0]?.text ?? '';
    assert.match(text, /^Failed to start 'typescript' language server: The language server exited while starting, with code 1\nIt wrote:\nThe TypeScript of the workspace \(TypeScript 7\.0\.2\) provides no tsserver\.js\n/);
    assert.match(text, /Set `configuration\.tsserver\.path` of the language to the tsserver\.js of a TypeScript 5 install/);
    assert.equal(client.isServerRunning('typescript'), false);
    const hover = await call(peer, 'get_hover', { file_path: join(project, 'greet.ts'), symbol: 'greet' });
    assert.equal(hover.content[0]?.text, "No language server is running, so nothing can answer for 'greet.ts': start_server with language_id 'typescript' starts one.");
  } finally {
    await peer.close();
  }
});
