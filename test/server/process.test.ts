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
import { test } from 'node:test';
import { Client } from '../../dist/server/client.js';
import { Logger } from '../../dist/server/logger.js';
import { getConfig } from '../fixture/setup.ts';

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
