/**
 * Shared setup of the tests that start the language server stand-in
 *
 * @module test/fixture/setup
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { InMemoryTransport, type JSONRPCMessage, type McpServer } from '@modelcontextprotocol/server';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Config } from '../../dist/server/config.js';

type Options = {
  configuration?: Record<string, unknown>;
  env?: Record<string, string>;
  path?: string;
  preferences?: { insertSpaces?: boolean; tabSize?: number };
  shutdownGracePeriodMs?: number;
  timeoutMs?: number;
};
type Peer = {
  close: () => Promise<void>;
  notifications: Record<string, unknown>[];
  notify: (method: string, params?: Record<string, unknown>) => Promise<void>;
  request: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
};
type ToolResult = { content: { text: string; type: string }[]; isError?: boolean; structuredContent?: { result?: unknown } };

/**
 * The fixture project, as an absolute path
 */
export const project = fileURLToPath(new URL('./project', import.meta.url));

/**
 * Writes a settings file that runs the stand-in server with this Node.js
 *
 * @param {Options} options - Settings to change from the defaults
 * @returns {string} Path of the lsp.json file
 */
export function getConfigFile(options: Options = {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'mcp-lsp-'));
  const file = join(directory, 'lsp.json');
  const server = fileURLToPath(new URL('./server.mjs', import.meta.url));
  writeFileSync(file, JSON.stringify({
    servers: {
      typescript: {
        args: [server],
        command: process.execPath,
        ...(options.configuration ? { configuration: options.configuration } : {}),
        env: options.env ?? {},
        extensions: ['.ts'],
        projects: [{ name: 'fixture', path: options.path ?? project, ...(options.preferences ? { preferences: options.preferences } : {}) }],
        settings: { loggingLevel: 'emergency', shutdownGracePeriodMs: options.shutdownGracePeriodMs ?? 10, timeoutMs: options.timeoutMs ?? 10000 }
      }
    }
  }));
  return file;
}

/**
 * Writes a configuration file for the fixture server and loads it
 *
 * @param {Options} [options] - Changes to the default configuration
 * @returns {Config} Validated configuration
 */
export function getConfig(options: Options = {}): Config {
  return Config.validate(getConfigFile(options));
}

/**
 * Connects a fresh server to an in-memory peer that speaks JSON-RPC, and initializes it
 *
 * @param {McpServer} server - Server to connect
 * @returns {Promise<Peer>} Peer that sends requests and notifications to the server
 */
export async function connect(server: McpServer): Promise<Peer> {
  const [local, remote] = InMemoryTransport.createLinkedPair();
  const waiting = new Map<number, (message: Record<string, unknown>) => void>();
  let id = 0;
  const notifications: Record<string, unknown>[] = [];
  local.onmessage = (message: JSONRPCMessage) => {
    const answer = message as Record<string, unknown>;
    if (answer.id === undefined) {
      notifications.push(answer);
    }
    const resolve = waiting.get(answer.id as number);
    if (resolve) {
      waiting.delete(answer.id as number);
      resolve(answer);
    }
  };
  await server.connect(remote);
  await local.start();
  const request = (method: string, params: Record<string, unknown> = {}) => new Promise<Record<string, unknown>>((resolve) => {
    id += 1;
    waiting.set(id, resolve);
    local.send({ jsonrpc: '2.0', id, method, params } as JSONRPCMessage);
  });
  const notify = (method: string, params?: Record<string, unknown>) => local.send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) } as JSONRPCMessage);
  await request('initialize', { capabilities: {}, clientInfo: { name: 'test', version: '0' }, protocolVersion: '2025-06-18' });
  await notify('notifications/initialized');
  return { close: () => local.close(), notifications, notify, request };
}

/**
 * Calls a tool and returns its result
 *
 * @param {Peer} peer - Connected peer
 * @param {string} name - Tool name
 * @param {Record<string, unknown>} [args] - Tool arguments, left out of the call when not given
 * @returns {Promise<ToolResult>} Result of the call
 */
export async function call(peer: Peer, name: string, args?: Record<string, unknown>): Promise<ToolResult> {
  const answer = await peer.request('tools/call', args === undefined ? { name } : { arguments: args, name });
  return answer.result as ToolResult;
}

/**
 * Copies the fixture project into a new git repository with one commit
 *
 * The graph tools keep answers only on a clean checkout and compare a branch
 * with its base, so their tests need a repository of their own.
 *
 * @returns {string} Path of the repository
 */
export function getRepository(): string {
  const directory = join(mkdtempSync(join(tmpdir(), 'mcp-lsp-repo-')), 'project');
  cpSync(project, directory, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=test', '-c', 'init.defaultBranch=main', ...args], { cwd: directory, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'fixture');
  return directory;
}
