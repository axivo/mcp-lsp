/**
 * Shared setup of the tests that start the language server stand-in
 *
 * @module test/fixture/setup
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Config } from '../../dist/server/config.js';

type Options = {
  configuration?: Record<string, unknown>;
  env?: Record<string, string>;
  path?: string;
  shutdownGracePeriodMs?: number;
};

/**
 * The fixture project, as an absolute path
 */
export const project = fileURLToPath(new URL('./project', import.meta.url));

/**
 * Writes a settings file that runs the stand-in server with this Node.js, and reads it back
 *
 * @param {Options} options - Settings to change from the defaults
 * @returns {Config} The validated settings
 */
export function getConfig(options: Options = {}): Config {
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
        projects: [{ name: 'fixture', path: options.path ?? project }],
        settings: { loggingLevel: 'emergency', shutdownGracePeriodMs: options.shutdownGracePeriodMs ?? 10, timeoutMs: 10000 }
      }
    }
  }));
  return Config.validate(file);
}
