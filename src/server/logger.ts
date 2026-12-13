/**
 * Logging utility for MCP server
 *
 * @module server/logger
 * @author AXIVO
 * @license BSD-3-Clause
 */

import type { LoggingLevel, McpServer } from '@modelcontextprotocol/server';
import { Config } from './config.js';

/**
 * Log message parameters
 *
 * @property {string} languageId - Language server identifier
 * @property {LoggingLevel} level - Log severity level
 * @property {string} message - Log message content
 */
type LogMessage = {
  languageId: string;
  level: LoggingLevel;
  message: string;
};

/**
 * Logger for MCP server with severity-based filtering
 *
 * Sends language server logs through the MCP protocol, filtered by the
 * logging level configured for each language server, and is the sink of the
 * SDK's own diagnostics, given to `McpServer` as its `logger` option. Those
 * go to stderr, never to stdout, which carries the protocol.
 *
 * @export
 * @class Logger
 */
export class Logger {
  private config: Config;
  private servers: Set<McpServer> = new Set();
  private static readonly levels: LoggingLevel[] = ['debug', 'info', 'notice', 'warning', 'error', 'critical', 'alert', 'emergency'];

  /**
   * Creates a new Logger instance
   *
   * @param {Config} config - Configuration instance for reading logging levels
   */
  constructor(config: Config) {
    this.config = config;
  }

  /**
   * Retrieves configured logging level for language server
   *
   * Reads loggingLevel setting from server configuration to determine
   * which log messages should be emitted based on severity filtering.
   * Defaults to 'info' if not configured.
   *
   * @private
   * @param {string} languageId - Language identifier
   * @returns {LoggingLevel} Configured logging level or 'info' if not set
   */
  private getLoggingLevel(languageId: string): LoggingLevel {
    const serverConfig = this.config.getServerConfig(languageId);
    return serverConfig.settings.loggingLevel ?? 'info';
  }

  /**
   * Adds a server the factory built, so logs reach the client it serves
   *
   * `serveStdio` builds one server for the connection, and at most a second
   * one to probe the protocol era, which it closes. Only a connected server
   * is sent a log, so the closed one receives nothing.
   *
   * @param {McpServer} server - Server built by `Mcp.createServer()`
   */
  addServer(server: McpServer): void {
    this.servers.add(server);
  }

  /**
   * Sends structured logging message via MCP protocol
   *
   * Emits log messages with severity-based filtering using syslog hierarchy.
   * Messages are only sent if their severity meets or exceeds the configured
   * loggingLevel threshold for the language server.
   *
   * @param {LogMessage} args - Log message parameters
   * @returns {Promise<void>} Promise that resolves when message is sent
   */
  async log(args: LogMessage): Promise<void> {
    if (Logger.levels.indexOf(args.level) < Logger.levels.indexOf(this.getLoggingLevel(args.languageId))) {
      return;
    }
    for (const server of this.servers) {
      if (server.isConnected()) {
        await server.sendLoggingMessage({ level: args.level, data: args.message });
      }
    }
  }

  /**
   * Writes a warning of the SDK to stderr
   *
   * The `logger` option of `McpServer` takes `debug` and `warn`, and a level
   * it does not find is discarded. The SDK writes `debug` with `console.debug`
   * by default, which goes to stdout and would corrupt the stdio protocol, so
   * this logger keeps only the warnings.
   *
   * @param {unknown[]} args - What the SDK reports
   */
  warn(...args: unknown[]): void {
    console.error('MCP SDK warning:', ...args);
  }
}
