/**
 * Real Language Server Tests
 *
 * Runs typescript-language-server, pyright and bash-language-server against
 * the small projects in `test/fixture/real`, for the answers a stand-in server
 * cannot show. Each test skips with the reason when its server is not on PATH.
 *
 * @module test/server/real
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { accessSync, constants, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '../../dist/server/client.js';
import { Config } from '../../dist/server/config.js';
import { Logger } from '../../dist/server/logger.js';
import { Mcp } from '../../dist/server/mcp.js';
import { call, connect } from '../fixture/setup.ts';

const real = fileURLToPath(new URL('../fixture/real', import.meta.url));

/**
 * A language server the tests can run
 */
const servers = {
  python: { args: ['--stdio'], command: 'pyright-langserver', extensions: ['.py'], project: 'python' },
  shell: { args: ['start'], command: 'bash-language-server', extensions: ['.sh'], project: 'shell' },
  typescript: { args: ['--stdio'], command: 'typescript-language-server', extensions: ['.ts'], project: 'typescript' }
};

type Language = keyof typeof servers;

/**
 * Finds a command on PATH
 *
 * @param {string} command - Command name
 * @returns {string | undefined} Its path, or undefined when PATH has none
 */
function which(command: string): string | undefined {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const path = join(directory, command);
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * Says why a language's test cannot run, or false when it can
 *
 * @param {Language} language - Language to run
 * @returns {string | false} Reason to skip
 */
function skip(language: Language): string | false {
  return which(servers[language].command) ? false : `${servers[language].command} is not on PATH`;
}

/**
 * Starts the server of a language on its fixture project and connects a peer
 *
 * @param {Language} language - Language to start
 * @param {number} [timeoutMs] - Request timeout of the server settings
 * @returns {Promise<object>} The client, a peer and a function that calls a tool for the language
 */
async function start(language: Language, timeoutMs = 60000) {
  const server = servers[language];
  const file = join(mkdtempSync(join(tmpdir(), 'mcp-lsp-real-')), 'lsp.json');
  writeFileSync(file, JSON.stringify({
    servers: {
      [language]: {
        args: server.args,
        command: which(server.command),
        extensions: server.extensions,
        projects: [{ name: server.project, path: join(real, server.project) }],
        settings: { loggingLevel: 'emergency', timeoutMs }
      }
    }
  }));
  const config = Config.validate(file);
  const logger = new Logger(config);
  const client = new Client(config, logger, '');
  const peer = await connect(new Mcp(client, config, logger, 250, '').createServer());
  const started = await call(peer, 'start_server', { language_id: language, project: server.project });
  assert.match(started.content[0]?.text ?? '', /^Successfully started/, started.content[0]?.text);
  const tool = (name: string, args: Record<string, unknown>) => call(peer, name, { language_id: language, ...args });
  const stop = async () => {
    await client.shutdown();
    await peer.close();
  };
  return { stop, tool };
}

test('typescript-language-server keeps running past its request timeout', { skip: skip('typescript'), timeout: 60000 }, async () => {
  const { stop, tool } = await start('typescript', 4000);
  try {
    await sleep(5000);
    const hover = await tool('get_hover', { file_path: join(real, 'typescript', 'app.ts'), symbol: 'run' });
    assert.equal(hover.content[0]?.text, 'app.ts:3 run\n```typescript\nfunction run(): number\n```');
  } finally {
    await stop();
  }
});

test('typescript-language-server: an import is not a second match of the class it imports', { skip: skip('typescript'), timeout: 60000 }, async () => {
  const { stop, tool } = await start('typescript');
  try {
    const result = await tool('get_symbol_references', { file_path: join(real, 'typescript', 'store.ts'), symbol: 'Store' });
    assert.deepEqual((result.content[0]?.text ?? '').split('\n'), [
      'store.ts:1: export class Store {',
      "app.ts:1: import { Store } from './store.js';",
      'app.ts:4: const store = new Store();',
      "Checked: references of the symbol at store.ts:1 in project 'typescript', 3 locations in 2 files"
    ]);
  } finally {
    await stop();
  }
});

test('typescript-language-server: lines count from 1 in the inputs and the text, from 0 in the raw answer', { skip: skip('typescript'), timeout: 60000 }, async () => {
  const { stop, tool } = await start('typescript');
  try {
    const result = await tool('get_symbol_definitions', { character: 21, file_path: join(real, 'typescript', 'app.ts'), line: 4 });
    assert.equal(result.content[0]?.text, "store.ts:1: export class Store {\nChecked: definitions of the symbol at app.ts:4 in project 'typescript', 1 location in 1 file");
    const [place] = result.structuredContent?.result as { range: { start: { character: number; line: number } }; uri: string }[];
    assert.ok(place?.uri.endsWith('/store.ts'));
    assert.deepEqual(place?.range.start, { character: 13, line: 0 });
  } finally {
    await stop();
  }
});

test('pyright: a decorated class is found on its class line, not its decorator', { skip: skip('python'), timeout: 60000 }, async () => {
  const { stop, tool } = await start('python');
  try {
    const file = join(real, 'python', 'shop.py');
    const hover = await tool('get_hover', { file_path: file, symbol: 'Order' });
    assert.match(hover.content[0]?.text ?? '', /^shop\.py:5 Order\n```python\nclass Order\(/);
    const references = await tool('get_symbol_references', { file_path: file, symbol: 'Order' });
    assert.deepEqual((references.content[0]?.text ?? '').split('\n'), [
      'shop.py:5: class Order:',
      'shop.py:15: def checkout(order: Order) -> float:',
      "Checked: references of the symbol at shop.py:5 in project 'python', 2 locations in 1 file"
    ]);
    const signature = await tool('get_signature', { character: 1, file_path: file, line: 1 });
    assert.equal(signature.content[0]?.text, 'get_signature found nothing at shop.py:1:1: the language server returned nothing for it.');
  } finally {
    await stop();
  }
});

test('bash-language-server: a function hover comes from its first use when its declaration has none', { skip: skip('shell'), timeout: 60000 }, async () => {
  const { stop, tool } = await start('shell');
  try {
    const hover = await tool('get_hover', { file_path: join(real, 'shell', 'deploy.sh'), symbol: 'rollout' });
    assert.match(hover.content[0]?.text ?? '', /^deploy\.sh:4 rollout\n.*\*\*rollout\*\*[\s\S]*Rolls the release out to one host/);
  } finally {
    await stop();
  }
});
