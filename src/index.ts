#!/usr/bin/env node
/**
 * MCP Server Entry Point
 *
 * @module index
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { Client } from './server/client.js';
import { Config } from './server/config.js';
import { Logger } from './server/logger.js';
import { type Database, Mcp } from './server/mcp.js';
import { Settings } from './server/settings.js';
import { Store } from './server/store.js';

/**
 * Error interface for Node.js errors with error codes
 *
 * Extends standard Error interface to include Node.js-specific error codes
 * for precise error classification and handling.
 *
 * @property {string} code - Node.js error code identifier (e.g., 'EPIPE', 'ENOENT')
 */
type CodeError = {
  code: string;
};

/**
 * Default workspace symbol query, which returns every symbol of a project
 */
const defaultQuery = '';

/**
 * Default pagination limit of the paginated tools
 */
const defaultLimit = 250;

/**
 * Checks if an error is an EPIPE error that should be handled gracefully
 *
 * EPIPE (Broken Pipe) errors occur when the client disconnects unexpectedly
 * and are normal for MCP server operations. This function identifies such errors
 * to prevent unnecessary process termination.
 *
 * @param {unknown} err - Error object to classify and check
 * @returns {boolean} True if error is EPIPE and should be ignored, false for other errors requiring handling
 */
function isEpipeError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  if (err.message?.includes('EPIPE') || ('code' in err && (err as CodeError).code === 'EPIPE')) {
    return true;
  }
  return false;
}

/**
 * Reads the languages and projects from the database of the settings file
 *
 * A database that cannot be read yet, before the first `update` or while it
 * is down, falls back to LSP_FILE_PATH when it is set, so the server still
 * starts, and `update` can then build the schema.
 *
 * @param {Settings} settings - Settings with the database connection
 * @param {string} [filePath] - lsp.json file of LSP_FILE_PATH
 * @returns {Promise<{ config: Config } & Omit<Database, 'file'>>} Configuration, projects with no checkout here, and the store
 */
async function loadDatabase(settings: Settings, filePath?: string): Promise<{ config: Config } & Omit<Database, 'file'>> {
  const store = new Store(settings, process.env.LSP_DB_OPTIONS);
  try {
    const loaded = await store.loadServers();
    return { config: Config.fromData(loaded.servers), missing: loaded.missing, store };
  } catch (error) {
    console.error(`Reading the database failed, run the update tool: ${error instanceof Error ? error.message : error}`);
    return { config: filePath ? Config.validate(filePath) : Config.fromData({}), missing: [], store };
  }
}

/**
 * Main entry point for the LSP-MCP Server with comprehensive error handling
 *
 * Initializes the language server protocol bridge for Model Context Protocol,
 * validates required environment configuration, establishes stdio communication
 * builds the language server client once and serves a fresh MCP server per
 * connection over stdio, with robust error handling for production deployment.
 *
 * Environment:
 * - LSP_CONFIG_PATH: Settings file with `database` and `computer`, `~/.claude/lsp/config.json` unless set
 * - LSP_COMPUTER: Name of this computer in the database, the host name unless set
 * - LSP_DB_OPTIONS: Connection options, like `-c role=lsp_admin`
 * - LSP_FILE_PATH: lsp.json file, read directly without a settings file, imported by `update` with one
 *
 * Error Handling:
 * - EPIPE errors are logged but don't terminate the process (normal client disconnection)
 * - Other uncaught exceptions terminate the process after logging
 * - Configuration errors exit with code 1
 *
 * @async
 * @function main
 * @throws {Error} When LSP_FILE_PATH is missing or server initialization fails
 * @returns {Promise<void>} Promise that resolves once stdio is being served
 */
async function main(): Promise<void> {
  process.on('uncaughtException', (error) => {
    console.error('Uncaught exception:', error.message);
    if (isEpipeError(error)) {
      console.error('EPIPE error caught, continuing operation.');
      return;
    }
    console.error('Fatal error:', error);
    process.exit(1);
  });
  process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled rejection at:', promise, 'reason:', reason);
    if (reason && isEpipeError(reason)) {
      console.error('EPIPE rejection caught, continuing operation.');
      return;
    }
  });
  const filePath = process.env.LSP_FILE_PATH;
  const settings = Settings.load(process.env.LSP_CONFIG_PATH, process.env.LSP_COMPUTER);
  if (!settings && !filePath) {
    console.error('Please set LSP_FILE_PATH, or create a settings file with `database` and `computer`.');
    process.exit(1);
  }
  const database = settings ? await loadDatabase(settings, filePath) : undefined;
  const config = database?.config ?? Config.validate(filePath as string);
  const logger = new Logger(config);
  const client = new Client(config, logger, defaultQuery, database?.store);
  const mcp = new Mcp(client, config, logger, defaultLimit, defaultQuery, database && { file: filePath, missing: database.missing, store: database.store });
  await mcp.loadSkills();
  serveStdio(() => mcp.createServer());
}

main().catch((error) => {
  console.error('Fatal error in main():', error);
  process.exit(1);
});
