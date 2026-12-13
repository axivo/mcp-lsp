/**
 * Process Manager and Communication Client
 * 
 * @module server/client
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { deepmerge } from 'deepmerge-ts';
import fg from 'fast-glob';
import gracefulFs from 'graceful-fs';
import { ChildProcess, exec, spawn } from 'node:child_process';
import { basename, extname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pLimit from 'p-limit';
import {
  CancellationTokenSource,
  createMessageConnection,
  MessageConnection,
  StreamMessageReader,
  StreamMessageWriter
} from 'vscode-jsonrpc/node.js';
import {
  ClientCapabilities,
  ConfigurationParams,
  ConfigurationRequest,
  DidChangeWorkspaceFoldersNotification,
  DidOpenTextDocumentNotification,
  ExitNotification,
  InitializedNotification,
  InitializeParams,
  InitializeRequest,
  InitializeResult,
  RegistrationParams,
  RegistrationRequest,
  ServerCapabilities,
  ShowMessageParams,
  ShowMessageRequest,
  ShutdownRequest,
  TextDocumentItem,
  UnregistrationParams,
  UnregistrationRequest,
  WorkspaceFolder,
  WorkspaceSymbolRequest
} from 'vscode-languageserver-protocol';
import { Config, ProjectConfig } from './config.js';
import { Logger } from './logger.js';
import { Store } from './store.js';
import { Uri } from './uri.js';

/**
 * Standardized response format for MCP tool execution
 * 
 * @interface Response
 * @property {Array<{type: 'text', text: string}>} content - Response content array with text type
 * @property {unknown} [data] - Optional structured data payload
 */
export type Response = {
  content: Array<{ type: 'text'; text: string }>;
  data?: unknown;
};

/**
 * Language server connection state and metadata
 * 
 * @interface ServerConnection
 * @property {ServerCapabilities} [capabilities] - LSP server capabilities after initialization
 * @property {MessageConnection} connection - JSON-RPC message connection
 * @property {boolean} initialized - Whether server completed initialization sequence
 * @property {string} name - Project name associated with this server connection
 * @property {ChildProcess} process - Node.js child process running the language server
 */
interface ServerConnection {
  capabilities?: ServerCapabilities;
  connection: MessageConnection;
  initialized: boolean;
  name: string;
  process: ChildProcess;
}

/**
 * Process Manager and Communication Client
 * 
 * Provides LSP server process management, JSON-RPC communication,
 * and file synchronization with proper lifecycle management.
 * 
 * @class Client
 */
export class Client {
  private config: Config;
  private connections: Map<string, ServerConnection> = new Map();
  private initializedProjects: Set<string> = new Set();
  private logger: Logger;
  private openedFiles: Map<string, Set<string>> = new Map();
  private projectFiles: Map<string, string[]> = new Map();
  private projectId: Map<string, string> = new Map();
  private projectPath: Map<string, string> = new Map();
  private query: string;
  private rateLimiter: Map<string, number> = new Map();
  private serverStartTimes: Map<string, number> = new Map();
  private stderrTail: Map<string, string[]> = new Map();
  private store: Store | undefined;
  private static readonly stderrLines = 8;
  private readonly execAsync = promisify(exec);
  private readonly readFileAsync = promisify(gracefulFs.readFile);
  private static readonly FallbackFilesLimit = 10;
  private static readonly defaultExcludes = ['bin', 'build', 'cache', 'coverage', 'dist', 'docs', 'examples', 'log', 'node_modules', 'obj', 'out', 'target', 'temp', 'tests', 'tmp', 'vendor', 'venv'];
  private static readonly testFolders = ['__tests__', 'spec', 'test', 'tests'];
  private static readonly shutdownWaitMs = 5000;

  /**
   * Creates a new Client instance
   * 
   * @param {Config} config - Validated configuration instance
   * @param {Logger} logger - Logger instance for structured logging
   * @param {string} query - Default query
   * @param {Store} [store] - Database of running servers and last projects, when a settings file names one
   */
  constructor(config: Config, logger: Logger, query: string, store?: Store) {
    this.config = config;
    this.logger = logger;
    this.query = query;
    this.store = store;
    process.on('SIGINT', () => this.shutdown());
    process.on('SIGTERM', () => this.shutdown());
  }

  /**
   * Gets package version from package.json
   * 
   * Reads version from package.json using URL resolution relative to module.
   * Returns error message string if reading fails rather than throwing.
   * 
   * @returns {string} Package version string or error message
   */
  static version(): string {
    try {
      const packagePath = fileURLToPath(new URL('../../package.json', import.meta.url));
      const packageJson = JSON.parse(gracefulFs.readFileSync(packagePath, 'utf8'));
      return packageJson.version;
    } catch (error) {
      return `Failed to read package.json version. ${error}`;
    }
  }

  /**
   * Checks project configuration validity for server operations
   * 
   * Validates that the language server is properly configured and the
   * specified project exists within the server's project list.
   * 
   * @private
   * @param {string} languageId - Language identifier
   * @param {string} [project] - Project name to validate, defaults to first project
   * @returns {{ config: { server: ReturnType<Config['getServerConfig']>; project: ProjectConfig } } | Response} Config object on success, error response on failure
   */
  private checkConfig(languageId: string, project?: string): { config: { server: ReturnType<Config['getServerConfig']>; project: ProjectConfig } } | Response {
    const serverConfig = this.config.getServerConfig(languageId);
    if (!serverConfig.command) {
      return this.response(this.notConfigured(languageId));
    }
    const projectConfig = project ? serverConfig.projects.find(id => id.name === project) : serverConfig.projects[0];
    if (!projectConfig) {
      return this.response(`Project '${project}' not found in '${languageId}' language server configuration: its projects are ${serverConfig.projects.map((item) => `'${item.name}'`).join(', ')}.`);
    }
    return { config: { server: serverConfig, project: projectConfig } };
  }

  /**
   * Checks and enforces rate limiting per language server
   * 
   * Uses sliding window rate limiting based on server configuration.
   * Cleans up expired rate limit entries automatically.
   * 
   * @private
   * @param {string} languageId - Language identifier
   * @returns {boolean} True if within rate limit, false if limit exceeded
   */
  private checkRateLimit(languageId: string): boolean {
    const serverConfig = this.config.getServerConfig(languageId);
    const now = Date.now();
    const key = `ratelimit:${languageId}:${Math.floor(now / serverConfig.settings.rateLimitWindowMs)}`;
    const current = this.rateLimiter.get(key) ?? 0;
    if (current >= serverConfig.settings.rateLimitMaxRequests) {
      const logMessage = `Rate limit exceeded: ${current}/${serverConfig.settings.rateLimitMaxRequests} requests`;
      this.logger.log({ languageId, level: 'warning', message: logMessage });
      return false;
    }
    this.rateLimiter.set(key, current + 1);
    for (const [k, _] of this.rateLimiter) {
      if (k < key) {
        this.rateLimiter.delete(k);
      }
    }
    return true;
  }

  /**
   * Creates a JSON-RPC message connection for a language server process
   * 
   * Sets up bidirectional communication using stdio streams and configures
   * request handlers based on server settings (configuration, messages, registration).
   * 
   * @private
   * @param {string} languageId - Language identifier for configuration lookup
   * @param {ChildProcess} process - Language server child process with stdio pipes
   * @returns {MessageConnection} Configured JSON-RPC message connection
   */
  private createConnection(languageId: string, process: ChildProcess): MessageConnection {
    const connection = createMessageConnection(
      new StreamMessageReader(process.stdout!),
      new StreamMessageWriter(process.stdin!)
    );
    connection.onError((error) => {
      return this.response(`Language server '${languageId}' error: ${error}`);
    });
    const serverConfig = this.config.getServerConfig(languageId);
    connection.onRequest(ConfigurationRequest.method, (params: ConfigurationParams) => {
      const logMessage = `ConfigurationRequest received: answering ${params.items.length} configuration items`;
      this.logger.log({ languageId, level: 'debug', message: logMessage });
      return params.items.map((item) => this.getConfigurationSection(serverConfig.configuration ?? {}, item.section));
    });
    connection.onRequest(ShowMessageRequest.method, (params: ShowMessageParams) => {
      const logMessage = 'ShowMessageRequest received and suppressed: returning null';
      this.logger.log({ languageId, level: 'debug', message: logMessage });
      return null;
    });
    connection.onRequest(RegistrationRequest.method, (params: RegistrationParams) => {
      const logMessage = 'RegistrationRequest received and suppressed: returning empty object';
      this.logger.log({ languageId, level: 'debug', message: logMessage });
      return {};
    });
    connection.onRequest(UnregistrationRequest.method, (params: UnregistrationParams) => {
      const logMessage = 'UnregistrationRequest received and suppressed: returning empty object';
      this.logger.log({ languageId, level: 'debug', message: logMessage });
      return {};
    });
    connection.listen();
    return connection;
  }

  /**
   * Deletes project path mappings for cleanup operations
   * 
   * Iterates through project path cache and removes all file-to-project
   * mappings for the specified project during server shutdown or cleanup.
   * 
   * @private
   * @param {string} project - Project name to remove from path mappings
   */
  private deleteProjectPath(project: string): void {
    for (const [filePath, cachedProject] of this.projectPath.entries()) {
      if (project === cachedProject) {
        this.projectPath.delete(filePath);
      }
    }
  }

  /**
   * Finds all files with specified extensions using fast-glob
   * 
   * Excludes common build/dependency directories by default.
   * Supports custom include/exclude patterns from project configuration.
   * 
   * @private
   * @param {string} cwd - Directory to search from
   * @param {string[]} extensions - File extensions to match (e.g., ['.ts', '.js'])
   * @param {ProjectConfig['patterns']} [patterns] - Optional include/exclude pattern configuration
   * @returns {Promise<string[]>} Array of absolute file paths matching criteria
   */
  private async findFiles(cwd: string, extensions: string[], patterns: ProjectConfig['patterns'] = {}): Promise<string[]> {
    if (extensions.length === 0) {
      return [];
    }
    const excludes = [...Client.defaultExcludes];
    const includePatterns = [extensions.length === 1 ? `**/*${extensions[0]}` : `**/*{${extensions.join(',')}}`];
    if (patterns?.include && patterns.include.length) {
      for (const pattern of patterns.include) {
        includePatterns.push(pattern);
        const index = excludes.findIndex(exclude => pattern.split('/').includes(exclude));
        if (index !== -1) {
          excludes.splice(index, 1);
        }
      }
    }
    const excludePatterns: string[] = ['**/.*', '**/__*/', ...excludes.map(pattern => `**/${pattern}`)];
    if (patterns?.exclude && patterns.exclude.length) {
      for (const pattern of patterns.exclude) {
        excludePatterns.push(pattern);
      }
    }
    return await fg(includePatterns, { cwd, absolute: true, onlyFiles: true, ignore: excludePatterns });
  }

  /**
   * Finds the part of a language server's configuration that a configuration request names
   *
   * A language server asks for its settings with `workspace/configuration`, one item
   * per section, such as `typescript` or `typescript.format`. Each item gets the
   * matching part of the configuration in the settings file, the whole
   * configuration when it names no section, or null when the settings have none.
   *
   * @private
   * @param {Record<string, unknown>} configuration - Configuration of the language server from the settings file
   * @param {string} [section] - Dotted section the server asks for
   * @returns {unknown} Matching part of the configuration, or null
   */
  private getConfigurationSection(configuration: Record<string, unknown>, section?: string): unknown {
    if (!section) {
      return configuration;
    }
    let value: unknown = configuration;
    for (const key of section.split('.')) {
      if (typeof value !== 'object' || value === null || !(key in value)) {
        return null;
      }
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  }

  /**
   * Gets the project this computer started last for a language, from the database
   *
   * Only a project the configuration still holds counts, and a database
   * error answers undefined, so the first project starts as before.
   *
   * @private
   * @param {string} languageId - Language identifier
   * @returns {Promise<string | undefined>} Project name, or undefined
   */
  private async getDefaultProject(languageId: string): Promise<string | undefined> {
    if (!this.store) {
      return undefined;
    }
    try {
      const name = await this.store.getDefault(languageId);
      return this.config.getServerConfig(languageId).projects.some((project) => project.name === name) ? name : undefined;
    } catch (error) {
      this.logger.log({ languageId, level: 'warning', message: `Reading the last project from the database failed: ${error}` });
      return undefined;
    }
  }

  /**
   * Gets the language ID for a specific project name
   * 
   * @private
   * @param {string} project - Project name
   * @returns {string | undefined} Language identifier for the project, or undefined if not found
   */
  private getLanguageId(project: string): string | undefined {
    for (const [languageId, projectName] of this.projectId.entries()) {
      if (projectName === project) {
        return languageId;
      }
    }
    return undefined;
  }

  /**
   * Gets server information for a specific file path using caching and extension matching
   * 
   * Converts relative paths to absolute, checks cache first for performance,
   * then searches through running servers to find project ownership based on
   * path prefixes and file extension compatibility.
   * 
   * @private
   * @param {string} filePath - Absolute or relative path to the file
   * @returns {string | null} Project name of the running server that handles the file, or null if no match
   */
  private getServerInfo(filePath: string): string | null {
    const absolutePath = isAbsolute(filePath) ? filePath : join(process.cwd(), filePath);
    const cachedProject = this.projectPath.get(absolutePath);
    if (cachedProject) {
      return cachedProject;
    }
    for (const project of this.connections.keys()) {
      for (const [languageId, runningProject] of this.projectId.entries()) {
        if (runningProject === project) {
          const serverConfig = this.config.getServerConfig(languageId);
          const projectConfig = serverConfig.projects.find(id => id.name === project);
          if (projectConfig && absolutePath.startsWith(projectConfig.path)) {
            for (const extension of serverConfig.extensions) {
              if (filePath.endsWith(extension)) {
                this.projectPath.set(absolutePath, project);
                return project;
              }
            }
          }
          break;
        }
      }
    }
    return null;
  }

  /**
   * Initializes project workspace by configuring workspace folders
   * 
   * Sends DidChangeWorkspaceFoldersNotification to inform language server
   * about workspace structure. Prevents duplicate initialization using cache.
   * 
   * @private
   * @param {string} languageId - Language identifier for server configuration lookup
   * @param {string} project - Project name to initialize workspace for
   * @returns {Promise<void>} Promise that resolves when workspace folders are configured
   */
  private async initializeProject(languageId: string, project: string): Promise<void> {
    if (!this.initializedProjects.has(project)) {
      this.initializedProjects.add(project);
    }
    const serverConfig = this.config.getServerConfig(languageId);
    const projectConfig = serverConfig.projects.find(id => id.name === project)!;
    const workspaceFolders: WorkspaceFolder[] = [{
      name: projectConfig.name,
      uri: Uri.fromPath(projectConfig.path)
    }];
    this.sendNotification(project, DidChangeWorkspaceFoldersNotification.method, {
      event: {
        added: workspaceFolders,
        removed: []
      }
    });
  }

  /**
   * Initializes language server using LSP initialization protocol
   * 
   * Sends InitializeRequest with client capabilities, workspace folders, and configuration.
   * Establishes server capabilities, opens initial file for indexing, and validates
   * server readiness through workspace symbol query or configuration-based check.
   * 
   * LSP Deprecation Status (as of LSP 3.17):
   * - rootPath is deprecated in favour of rootUri
   * - rootUri is deprecated in favour of workspaceFolders, still required by TypeScript interface
   * - workspaceFolders is current modern standard
   * 
   * Both rootUri and workspaceFolders properties are provided for maximum compatibility:
   * - Many language servers still rely on rootUri for workspace symbol indexing
   * - Modern servers prefer workspaceFolders for multi-root workspace support
   * - If both provided, rootUri takes precedence for workspace detection
   * 
   * @private
   * @param {string} languageId - Language identifier for configuration and capability setup
   * @param {string} project - Project name for workspace and connection management
   * @returns {Promise<void>} Promise that resolves when LSP initialization sequence completes
   */
  private async initializeServer(languageId: string, project: string): Promise<void> {
    const serverConnection = this.connections.get(project)!;
    const serverConfig = this.config.getServerConfig(languageId);
    const projectConfig = serverConfig.projects.find(id => id.name === project)!;
    const workspaceFolders: WorkspaceFolder[] = [{
      name: projectConfig.name,
      uri: Uri.fromPath(projectConfig.path)
    }];
    const initParams: InitializeParams = {
      capabilities: this.setClientCapabilities(languageId),
      clientInfo: { name: 'mcp-lsp-client', version: Client.version() },
      initializationOptions: serverConfig.configuration ?? {},
      processId: process.pid,
      rootPath: projectConfig.path,
      rootUri: Uri.fromPath(projectConfig.path),
      workspaceFolders
    };
    const tokenSource = new CancellationTokenSource();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<InitializeResult>((_, reject) => {
      timer = setTimeout(() => {
        tokenSource.cancel();
        if (!serverConnection.process.killed) {
          serverConnection.process.kill('SIGKILL');
        }
        this.initializedProjects.delete(project);
        reject(new Error(`Initialization timed out after ${serverConfig.settings.timeoutMs}ms`));
      }, serverConfig.settings.timeoutMs);
    });
    try {
      const exited = new Promise<InitializeResult>((_, reject) => {
        serverConnection.process.once('exit', (code, signal) => reject(new Error(`The language server exited while starting, with ${code === null ? `signal ${signal}` : `code ${code}`}`)));
      });
      const initializeResult = await Promise.race([
        serverConnection.connection.sendRequest(
          InitializeRequest.method,
          initParams,
          tokenSource.token
        ),
        exited,
        timeout
      ]) as InitializeResult;
      serverConnection.capabilities = initializeResult.capabilities;
      serverConnection.connection.sendNotification(InitializedNotification.method, {});
      await this.setFilesCache(project, projectConfig, serverConfig.extensions);
      await this.initializeProject(languageId, project);
      const projectFiles = this.projectFiles.get(project);
      try {
        if (projectFiles && projectFiles.length) {
          let openFiles = false;
          const capabilities = this.getServerCapabilities(languageId);
          if (capabilities && capabilities.workspaceSymbolProvider === true) {
            try {
              const params = { query: this.query };
              await serverConnection.connection.sendRequest(WorkspaceSymbolRequest.method, params);
              const logMessage = 'WorkspaceSymbolRequest success: openFiles after initialization';
              this.logger.log({ languageId, level: 'debug', message: logMessage });
            } catch (error) {
              openFiles = true;
              const logMessage = 'WorkspaceSymbolRequest failure: openFiles before retry';
              this.logger.log({ languageId, level: 'debug', message: logMessage });
              await this.openFiles(languageId, project, projectFiles);
              const params = { query: this.query };
              await serverConnection.connection.sendRequest(WorkspaceSymbolRequest.method, params);
            }
          }
          serverConnection.initialized = true;
          const logMessage = 'Server initialization completed: ready for requests';
          this.logger.log({ languageId, level: 'info', message: logMessage });
          if (!openFiles) {
            const logMessage = 'Server initialization completed: openFiles required';
            this.logger.log({ languageId, level: 'debug', message: logMessage });
            await this.openFiles(languageId, project, projectFiles);
          }
        }
      } catch (error) {
        const logMessage = `Server initialization failed: ${error}`;
        this.logger.log({ languageId, level: 'error', message: logMessage });
        serverConnection.initialized = false;
      }
    } finally {
      clearTimeout(timer);
      tokenSource.dispose();
    }
  }

  /**
   * Checks whether a process is still running
   *
   * @private
   * @param {number} pid - Process id
   * @returns {boolean} True when the process exists
   */
  private isRunning(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as { code?: string }).code === 'EPERM';
    }
  }

  /**
   * Opens a single file in the language server using DidOpenTextDocument notification
   * 
   * Converts file path to URI, reads file content, and tracks opened files per project.
   * Skips files already opened to avoid duplicate notifications.
   * 
   * @private
   * @param {string} languageId - Language identifier for TextDocumentItem creation
   * @param {string} project - Project name for file tracking and connection lookup
   * @param {string} filePath - Absolute file path to read and open
   * @returns {Promise<Response | null>} Error response if file read fails, null on successful open
   */
  private async openFile(languageId: string, project: string, filePath: string): Promise<Response | null> {
    const uri = Uri.fromPath(filePath);
    let openedSet = this.openedFiles.get(project);
    if (!openedSet) {
      openedSet = new Set<string>();
      this.openedFiles.set(project, openedSet);
    }
    if (openedSet.has(uri)) {
      return null;
    }
    try {
      const text = await this.readFileAsync(filePath, 'utf8');
      const textDocument: TextDocumentItem = {
        languageId,
        uri,
        text,
        version: 1
      };
      this.sendNotification(project, DidOpenTextDocumentNotification.method, {
        textDocument
      });
      openedSet.add(uri);
      this.openedFiles.set(project, openedSet);
      return null;
    } catch (error) {
      return this.response(`Failed to read '${filePath}' file: ${error}`);
    }
  }

  /**
   * Opens multiple files in the language server with concurrency control
   * 
   * Uses p-limit for controlled concurrency based on server settings.
   * Implements timeout handling with fallback to first 10 files on timeout.
   * 
   * @private
   * @param {string} languageId - Language identifier for configuration lookup
   * @param {string} project - Project name for file tracking
   * @param {string[]} files - Array of absolute file paths to open
   * @param {number} [timeout] - Optional timeout in milliseconds for operation
   * @returns {Promise<void>} Promise that resolves when all files are opened or timeout occurs
   * @throws {Error} When timeout occurs during file loading
   */
  private async openFiles(languageId: string, project: string, files: string[], timeout?: number): Promise<void> {
    if (files.length === 0) {
      return;
    }
    const serverConfig = this.config.getServerConfig(languageId);
    const fileReadLimit = pLimit(serverConfig.settings.maxConcurrentFileReads);
    const openFiles = files.map(file =>
      fileReadLimit(() => this.openFile(languageId, project, file))
    );
    if (timeout) {
      try {
        const abortController = new AbortController();
        const timeoutId = setTimeout(() => abortController.abort(), timeout);
        await Promise.race([
          Promise.allSettled(openFiles),
          new Promise<void>((_, reject) => {
            abortController.signal.addEventListener('abort', () => reject(new Error('Timeout')));
          })
        ]);
        clearTimeout(timeoutId);
      } catch (error) {
        const fallbackFiles = files.slice(0, Math.min(Client.FallbackFilesLimit, files.length));
        const fallbackPromises = fallbackFiles.map(file =>
          fileReadLimit(() => this.openFile(languageId, project, file))
        );
        await Promise.allSettled(fallbackPromises);
        throw error;
      }
    } else {
      await Promise.allSettled(openFiles);
    }
  }

  /**
   * Records a started language server in the database
   *
   * Clears rows of this computer whose process is gone, and leaves alone a
   * running process another session started, since only the session that
   * started a server may stop it. A database error is logged, never thrown,
   * so the language server works without the database.
   *
   * @private
   * @param {string} languageId - Language identifier
   * @param {string} project - Project name
   * @param {number} [pid] - Process id of the language server
   * @returns {Promise<void>}
   */
  private async recordStart(languageId: string, project: string, pid?: number): Promise<void> {
    if (!this.store || pid === undefined) {
      return;
    }
    try {
      for (const row of await this.store.getRunning(languageId)) {
        if (row.pid === pid) {
          continue;
        }
        if (!this.isRunning(row.pid)) {
          await this.store.removeRunning(row.pid);
          this.logger.log({ languageId, level: 'info', message: `Removed stale running server record, pid ${row.pid} has stopped` });
        } else {
          this.logger.log({ languageId, level: 'notice', message: `pid ${row.pid} is running and isn't ours (${row.startedBy}), left it` });
        }
      }
      await this.store.addRunning(pid, languageId, project);
      await this.store.setDefault(languageId, project);
    } catch (error) {
      this.logger.log({ languageId, level: 'warning', message: `Recording the started server in the database failed: ${error}` });
    }
  }

  /**
   * Forgets a stopped language server in the database
   *
   * @private
   * @param {string | undefined} languageId - Language identifier, for the log
   * @param {number} [pid] - Process id of the language server
   * @returns {Promise<void>}
   */
  private async recordStop(languageId: string | undefined, pid?: number): Promise<void> {
    if (!this.store || pid === undefined) {
      return;
    }
    try {
      await this.store.removeRunning(pid);
    } catch (error) {
      this.logger.log({ languageId: languageId ?? '', level: 'warning', message: `Removing the stopped server from the database failed: ${error}` });
    }
  }

  /**
   * Sets comprehensive LSP client capabilities for initialization
   * 
   * Configures support for all major LSP features including completion,
   * hover, definition, references, formatting, and workspace operations.
   * Merges with server-specific capability overrides from configuration.
   * 
   * @private
   * @param {string} languageId - Language identifier for server-specific capability overrides
   * @returns {ClientCapabilities} Complete LSP client capabilities object
   */
  private setClientCapabilities(languageId: string): ClientCapabilities {
    const capabilities: ClientCapabilities = {
      general: { positionEncodings: ['utf-8', 'utf-16'] },
      textDocument: {
        callHierarchy: { dynamicRegistration: false },
        codeAction: {
          dataSupport: true,
          disabledSupport: true,
          dynamicRegistration: false,
          isPreferredSupport: true,
          resolveSupport: { properties: ['edit'] }
        },
        completion: {
          dynamicRegistration: false,
          completionItem: {
            deprecatedSupport: true,
            insertReplaceSupport: true,
            resolveSupport: { properties: ['additionalTextEdits', 'detail', 'documentation'] },
            snippetSupport: true,
            tagSupport: { valueSet: [1] }
          },
          completionItemKind: {}
        },
        colorProvider: { dynamicRegistration: false },
        definition: { dynamicRegistration: false },
        documentLink: { dynamicRegistration: false },
        documentSymbol: { dynamicRegistration: false },
        foldingRange: { dynamicRegistration: false },
        formatting: { dynamicRegistration: false },
        hover: {
          dynamicRegistration: false,
          contentFormat: ['markdown', 'plaintext']
        },
        implementation: { dynamicRegistration: false },
        inlayHint: { dynamicRegistration: false },
        linkedEditingRange: { dynamicRegistration: false },
        rangeFormatting: { dynamicRegistration: false },
        references: { dynamicRegistration: false },
        rename: { dynamicRegistration: false },
        selectionRange: { dynamicRegistration: false },
        signatureHelp: {
          contextSupport: true,
          dynamicRegistration: false,
          signatureInformation: {
            documentationFormat: ['markdown', 'plaintext'],
            parameterInformation: { labelOffsetSupport: true },
            activeParameterSupport: true
          }
        },
        synchronization: {
          didSave: true,
          dynamicRegistration: false,
          willSave: true,
          willSaveWaitUntil: true
        },
        typeDefinition: { dynamicRegistration: false },
        typeHierarchy: { dynamicRegistration: false }
      },
      workspace: {
        applyEdit: true,
        configuration: true,
        didChangeConfiguration: { dynamicRegistration: false },
        didChangeWatchedFiles: { dynamicRegistration: false },
        executeCommand: { dynamicRegistration: false },
        symbol: {
          dynamicRegistration: false,
          symbolKind: {
            valueSet: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26]
          }
        },
        workspaceEdit: {
          documentChanges: true,
          failureHandling: 'textOnlyTransactional',
          resourceOperations: ['create', 'delete', 'rename']
        },
        workspaceFolders: true
      }
    };
    const serverConfig = this.config.getServerConfig(languageId);
    return deepmerge(capabilities, serverConfig.capabilities ?? {});
  }

  /**
   * Sets files cache for a specific project using glob pattern matching
   * 
   * Discovers all files matching configured extensions within project path,
   * populates language ID cache for file-to-project mapping, and stores
   * file lists for efficient project file management.
   * 
   * @private
   * @param {string} project - Project name for cache key
   * @param {ProjectConfig} projectConfig - Project configuration with path and patterns
   * @param {string[]} extensions - File extensions to match during discovery
   * @returns {Promise<void>} Promise that resolves when file discovery and caching complete
   */
  private async setFilesCache(project: string, projectConfig: ProjectConfig, extensions: string[]): Promise<void> {
    const files = await this.findFiles(projectConfig.path, extensions, projectConfig.patterns);
    if (files.length) {
      files.forEach(filePath => {
        this.projectPath.set(filePath, project);
      });
      this.projectFiles.set(project, files);
    }
  }

  /**
   * Sets process event handlers for language server lifecycle management
   * 
   * Configures cleanup handlers for process termination that remove project mappings,
   * clear file caches, close connections, and clean up tracking data structures
   * to prevent memory leaks and stale references. The server's stderr is read
   * into the debug log, so a chatty server never blocks on a full pipe.
   * 
   * @private
   * @param {string} project - Project name for cleanup scope identification
   * @param {ChildProcess} process - Language server process to monitor for lifecycle events
   */
  private setProcessHandlers(project: string, process: ChildProcess): void {
    const cleanup = () => {
      const languageId = this.getLanguageId(project);
      if (languageId) {
        this.projectId.delete(languageId);
      }
      this.deleteProjectPath(project);
      this.connections.delete(project);
      this.openedFiles.delete(project);
      this.projectFiles.delete(project);
      this.serverStartTimes.delete(project);
    };
    process.on('error', cleanup);
    process.on('exit', cleanup);
    process.stderr?.setEncoding('utf8');
    process.stderr?.on('data', (chunk: string) => {
      const languageId = this.getLanguageId(project);
      for (const line of chunk.split(/\r?\n/).filter((text) => text.trim())) {
        this.logger.log({ languageId: languageId ?? project, level: 'debug', message: `Language server stderr: ${line}` });
        const tail = this.stderrTail.get(project) ?? [];
        tail.push(line.trim());
        this.stderrTail.set(project, tail.slice(-Client.stderrLines));
      }
    });
  }

  /**
   * Waits for a process to exit, up to a time limit
   *
   * Checks `exitCode` and `signalCode`, which Node.js sets only once the process
   * has actually exited, unlike `killed`, which is set as soon as a signal is sent.
   *
   * @private
   * @param {ChildProcess} child - Process to wait for
   * @param {number} timeoutMs - Longest wait in milliseconds
   * @returns {Promise<boolean>} True when the process exited within the time limit
   */
  private waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
    if (child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const done = (exited: boolean) => {
        clearTimeout(timer);
        child.removeListener('exit', handleExit);
        resolve(exited);
      };
      const handleExit = () => {
        done(true);
      };
      const timer = setTimeout(() => {
        done(false);
      }, timeoutMs);
      child.once('exit', handleExit);
    });
  }

  /**
   * Lists the test folders the project's file patterns leave out
   *
   * The project files are opened in the language server, so a test folder
   * left out by the patterns is one whose tests no walk can find. `tests` is
   * left out by default, unless an include pattern names it.
   *
   * @param {string} languageId - Language identifier
   * @returns {string[]} Test folder names left out, empty when none are
   */
  getExcludedTestFolders(languageId: string): string[] {
    const project = this.getProject(languageId);
    if (!project) {
      return [];
    }
    const included = new Set((project.patterns?.include ?? []).flatMap((pattern) => pattern.split('/')));
    const excluded = new Set((project.patterns?.exclude ?? []).flatMap((pattern) => pattern.split('/')));
    return Client.testFolders.filter((folder) => excluded.has(folder) || (Client.defaultExcludes.includes(folder) && !included.has(folder)));
  }

  /**
   * Gets the configuration of the project a language server is running
   *
   * @param {string} languageId - Language identifier
   * @returns {ProjectConfig | undefined} Project configuration, or undefined when the server is not running
   */
  getProject(languageId: string): ProjectConfig | undefined {
    const name = this.projectId.get(languageId);
    return name ? this.config.getServerConfig(languageId).projects.find((project) => project.name === name) : undefined;
  }

  /**
   * Gets the project name for a specific language ID
   * 
   * Retrieves the currently active project name associated with a language server.
   * Returns undefined if no project is running for the specified language.
   * 
   * @param {string} languageId - Language identifier
   * @returns {string | undefined} Project name for the language, or undefined if not found
   */
  getProjectId(languageId: string): string | undefined {
    return this.projectId.get(languageId);
  }

  /**
   * Gets the project of the running language server that handles a file
   *
   * @param {string} filePath - Absolute or relative path to the file
   * @returns {{ name: string; path: string; preferences: object } | undefined} Project name, path and formatting preferences, or undefined when no running server handles the file
   */
  getProjectRoot(filePath: string): { name: string; path: string; preferences: NonNullable<ProjectConfig['preferences']> } | undefined {
    const project = this.getServerInfo(filePath);
    const languageId = project ? this.getLanguageId(project) : undefined;
    if (!project || !languageId) {
      return undefined;
    }
    const projectConfig = this.config.getServerConfig(languageId).projects.find((id) => id.name === project);
    return projectConfig ? { name: projectConfig.name, path: projectConfig.path, preferences: projectConfig.preferences ?? {} } : undefined;
  }

  /**
   * Gets the cached project files for a specific project
   * 
   * Retrieves the list of discovered files from cache or performs file discovery
   * if cache is empty. Returns null if server or project configuration is invalid.
   * 
   * @param {string} languageId - Language identifier for server configuration lookup
   * @param {string} project - Project name to retrieve files for
   * @returns {Promise<string[] | null>} Promise that resolves with array of absolute file paths, or null if configuration invalid
   */
  async getProjectFiles(languageId: string, project: string): Promise<string[] | null> {
    if (!this.config.hasServerConfig(languageId)) {
      return null;
    }
    const serverConfig = this.config.getServerConfig(languageId);
    const projectConfig = serverConfig.projects.find(id => id.name === project);
    if (!projectConfig) {
      return null;
    }
    let projectFiles = this.projectFiles.get(project);
    if (!projectFiles) {
      await this.setFilesCache(project, projectConfig, serverConfig.extensions);
      projectFiles = this.projectFiles.get(project);
    }
    return projectFiles || null;
  }

  /**
   * Gets server capabilities for a specific language server
   * 
   * Retrieves LSP capabilities from initialized server connection.
   * Returns undefined if server is not running or not yet initialized.
   * 
   * @param {string} languageId - Language identifier for server lookup
   * @returns {ServerCapabilities | undefined} LSP server capabilities object, or undefined if server not available or not initialized
   */
  getServerCapabilities(languageId: string): ServerCapabilities | undefined {
    const project = this.projectId.get(languageId);
    if (project) {
      const serverConnection = this.connections.get(project);
      if (serverConnection?.capabilities) {
        const logMessage = `Server capabilities retrieved: ${JSON.stringify(serverConnection.capabilities)}`;
        this.logger.log({ languageId, level: 'debug', message: logMessage });
      }
      return serverConnection?.capabilities;
    }
    return undefined;
  }

  /**
   * Gets server connection for status checking
   * 
   * Retrieves the active server connection object including process and initialization state.
   * Used primarily for status monitoring and diagnostic operations.
   * 
   * @param {string} languageId - Language identifier for server lookup
   * @returns {ServerConnection | undefined} Server connection with process and state information, or undefined if not running
   */
  getServerConnection(languageId: string): ServerConnection | undefined {
    const project = this.projectId.get(languageId);
    if (project) {
      return this.connections.get(project);
    }
    return undefined;
  }

  /**
   * Gets the file extensions a language server handles
   *
   * @param {string} languageId - Language identifier
   * @returns {string[]} Extensions, like `.ts`
   */
  getServerExtensions(languageId: string): string[] {
    return this.config.getServerConfig(languageId).extensions;
  }

  /**
   * Gets all configured servers
   * 
   * Retrieves the complete list of language server identifiers from configuration.
   * Includes both running and non-running servers.
   * 
   * @returns {string[]} Array of language server identifiers from configuration
   */
  getServers(): string[] {
    return this.config.getServers();
  }

  /**
   * Gets the uptime of a specific language server in milliseconds
   * 
   * Calculates elapsed time since server startup using cached start timestamp.
   * Returns zero if server is not currently running.
   * 
   * @param {string} languageId - Language identifier for server lookup
   * @returns {number} Server uptime in milliseconds since startup, or 0 if server not running
   */
  getServerUptime(languageId: string): number {
    const project = this.projectId.get(languageId);
    if (project) {
      const timer = this.serverStartTimes.get(project);
      if (timer) {
        return Date.now() - timer;
      }
    }
    return 0;
  }

  /**
   * Checks if a language server is alive and can handle the specified project path
   * 
   * Validates that the server is running and that the specified path falls within
   * the server's configured project path. Used for routing file requests to appropriate servers.
   * 
   * @param {string} languageId - Language identifier for server lookup
   * @param {string} path - Absolute file or project path to validate against server configuration
   * @returns {boolean} True if server is running and path is within server's project scope, false otherwise
   */
  isServerAlive(languageId: string, path: string): boolean {
    const project = this.projectId.get(languageId);
    if (project && this.connections.has(project)) {
      const serverConfig = this.config.getServerConfig(languageId);
      const projectConfig = serverConfig.projects.find(id => id.name === project);
      return projectConfig ? path.startsWith(projectConfig.path) : false;
    }
    return false;
  }

  /**
   * Checks if a specific language server is currently running
   * 
   * Verifies that a server process exists and has an active connection.
   * Does not check initialization or readiness state.
   * 
   * @param {string} languageId - Language identifier for server lookup
   * @returns {boolean} True if server process is running with active connection, false otherwise
   */
  isServerRunning(languageId: string): boolean {
    const project = this.projectId.get(languageId);
    return project ? this.connections.has(project) : false;
  }

  /**
   * Loads all project files into the language server for workspace analysis
   * 
   * Opens all cached project files that haven't been opened yet.
   * Supports optional timeout with fallback behavior for large projects.
   * 
   * @param {string} languageId - Language identifier
   * @param {string} project - Project name to load files for
   * @param {number} [timeout] - Optional timeout in milliseconds for file loading
   * @returns {Promise<Response>} Standardized response with loading results and timing
   */
  async loadProjectFiles(languageId: string, project: string, timeout?: number): Promise<Response> {
    const timer = Date.now();
    const result = this.checkConfig(languageId, project);
    if ('content' in result) {
      return result;
    }
    const { config } = result;
    if (!this.connections.has(project)) {
      return this.response(this.notRunning(languageId, project));
    }
    const projectFiles = await this.getProjectFiles(languageId, project);
    if (!projectFiles) {
      return this.response(`Files not found for '${project}' project in '${languageId}' language server.`);
    }
    if (!this.initializedProjects.has(project)) {
      this.initializedProjects.add(project);
    }
    if (timeout) {
      try {
        await this.openFiles(languageId, project, projectFiles, timeout);
      } catch (error) {
        const message = `Timeout loading project files for '${project}' project in '${languageId}' language server.`;
        return this.response(message, false, {
          languageId,
          project,
          files: projectFiles.length,
          path: config.project.path,
          timeout: `${timeout}ms`
        });
      }
    } else {
      await this.openFiles(languageId, project, projectFiles);
    }
    const elapsed = Date.now() - timer;
    const message = `Successfully loaded project files for '${project}' project in '${languageId}' language server.`;
    return this.response(message, false, {
      languageId,
      project,
      files: projectFiles.length,
      path: config.project.path,
      time: `${elapsed}ms`
    });
  }

  /**
   * Creates a standardized MCP response format
   * 
   * Converts language server responses into the MCP-compliant format
   * with optional structured data payload.
   * 
   * @param {unknown} message - Response message (string or object)
   * @param {boolean} [stringify=false] - Whether to JSON stringify non-string messages
   * @param {unknown} [data] - Optional structured data to include in response
   * @returns {Response} MCP-compliant response with content array and optional data
   */
  response(message: unknown, stringify: boolean = false, data?: unknown): Response {
    const text = typeof message === 'string' && !stringify ? message : JSON.stringify(message);
    const result: Response = { content: [{ type: 'text', text }] };
    if (data) {
      result.data = data;
    }
    return result;
  }

  /**
   * Says that a language is not configured, naming the ones that are
   *
   * The bridge's own errors end with what to do next, because the agent
   * reading them has only the tools to go on. Errors a language server sends
   * stay as it wrote them.
   *
   * @param {string} languageId - Language asked for
   * @returns {string} One sentence
   */
  notConfigured(languageId: string): string {
    const languages = this.config.getServers();
    return `Language server '${languageId}' is not configured: ${languages.length ? `the configured languages are ${languages.map((id) => `'${id}'`).join(', ')}` : 'no language is configured'}.`;
  }

  /**
   * Says that a language server or one of its projects is not running, and which tool starts it
   *
   * @param {string} languageId - Language asked for
   * @param {string} [project] - Project asked for
   * @returns {string} One sentence
   */
  notRunning(languageId: string, project?: string): string {
    const running = this.projectId.get(languageId);
    if (project && running && running !== project) {
      return `Language server '${languageId}' for project '${project}' is not running: it runs project '${running}', and restart_server with project '${project}' switches it.`;
    }
    const subject = project ? `Language server '${languageId}' for project '${project}'` : `Language server '${languageId}'`;
    return `${subject} is not running: start_server with language_id '${languageId}'${project ? ` and project '${project}'` : ''} starts it.`;
  }

  /**
   * Restarts a language server with the same or a different project
   * 
   * @param {string} languageId - Language identifier
   * @param {string} project - Project name to start after stopping
   * @returns {Promise<Response>} Promise that resolves with restart result
   */
  async restartServer(languageId: string, project: string): Promise<Response> {
    const result = this.checkConfig(languageId, project);
    if ('content' in result) {
      return result;
    }
    try {
      const timer = Date.now();
      const runningProject = this.projectId.get(languageId);
      if (runningProject) {
        await this.stopServer(runningProject);
        this.initializedProjects.delete(runningProject);
      }
      const response = await this.startServer(languageId, project);
      if (!response.data) {
        return response;
      }
      const responseData = response.data as { path?: string; pid?: number };
      const elapsed = Date.now() - timer;
      const message = `Successfully restarted '${languageId}' language server with '${project}' project.`;
      return this.response(message, false, {
        languageId,
        project,
        path: responseData.path,
        pid: responseData.pid,
        time: `${elapsed}ms`
      });
    } catch (error) {
      return this.response(`Error restarting '${languageId}' language server: ${error}`);
    }
  }

  /**
   * Sends a typed JSON-RPC notification to a language server
   * 
   * Sends fire-and-forget notifications that don't expect responses.
   * Validates connection state before attempting to send.
   * 
   * @param {string} project - Project name for connection lookup
   * @param {string} method - LSP method name (e.g., 'textDocument/didOpen')
   * @param {unknown} params - Method-specific parameters matching LSP specification
   */
  sendNotification(project: string, method: string, params: unknown): void {
    const serverConnection = this.connections.get(project);
    if (!serverConnection || !serverConnection.process.stdin) {
      return;
    }
    serverConnection.connection.sendNotification(method, params);
  }

  /**
   * Sends a typed JSON-RPC request to a language server with rate limiting
   * 
   * Enforces rate limits, validates connection state, handles workspace initialization
   * for workspace symbol requests, and provides standardized error responses.
   * 
   * @param {string} languageId - Language identifier for rate limiting and configuration
   * @param {string} project - Project name for connection and workspace management
   * @param {string} method - LSP method name (e.g., 'textDocument/completion')
   * @param {unknown} params - Method-specific parameters matching LSP specification
   * @param {AbortSignal} [signal] - Signal of the tool call, its abort sends `$/cancelRequest` to the language server
   * @param {boolean} [counted] - Counts toward the rate limit, false for the requests of one graph walk after its first
   * @returns {Promise<unknown>} LSP response data or standardized error response
   */
  async sendRequest(languageId: string, project: string, method: string, params: unknown, signal?: AbortSignal, counted: boolean = true): Promise<unknown> {
    if (counted && !this.checkRateLimit(languageId)) {
      const { rateLimitMaxRequests, rateLimitWindowMs } = this.config.getServerConfig(languageId).settings;
      return this.response(`Rate limit exceeded for '${languageId}' language server: it takes ${rateLimitMaxRequests} requests every ${rateLimitWindowMs / 1000} seconds, so ask again in a moment.`);
    }
    const serverConnection = this.connections.get(project);
    if (!serverConnection || !serverConnection.process.stdin) {
      return this.response(this.notRunning(languageId, project));
    }
    if (signal?.aborted) {
      return this.response(`Request cancelled for '${method}' method.`);
    }
    const tokenSource = new CancellationTokenSource();
    const cancel = () => tokenSource.cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      return await serverConnection.connection.sendRequest(method, params, tokenSource.token);
    } catch (error) {
      if (signal?.aborted) {
        return this.response(`Request cancelled for '${method}' method.`);
      }
      return this.response(`Request failed for '${method}' method: ${error}`);
    } finally {
      signal?.removeEventListener('abort', cancel);
      tokenSource.dispose();
    }
  }

  /**
   * Sends a file-specific request to the appropriate language server
   * 
   * Determines which language server handles the file, opens all project files
   * for document-level requests to ensure proper indexing, then routes the
   * request to the correct server connection.
   * 
   * @param {string} file - Absolute or relative path to the target file
   * @param {string} method - LSP method name (e.g., 'textDocument/hover')
   * @param {unknown} params - Method-specific parameters with file URI
   * @param {AbortSignal} [signal] - Signal of the tool call, its abort sends `$/cancelRequest` to the language server
   * @param {boolean} [counted] - Counts toward the rate limit, false for the requests of one graph walk after its first
   * @returns {Promise<unknown>} LSP response data or error message string
   */
  async sendServerRequest(file: string, method: string, params: unknown, signal?: AbortSignal, counted: boolean = true): Promise<unknown> {
    const project = this.getServerInfo(file);
    if (!project) {
      const extension = extname(file);
      const language = this.config.getServers().find((id) => this.config.getServerConfig(id).extensions.includes(extension));
      const start = language ? `start_server with language_id '${language}' starts one` : `no language in the configuration handles '${extension || basename(file)}' files`;
      if (this.connections.size === 0) {
        return `No language server is running, so nothing can answer for '${basename(file)}': ${start}.`;
      }
      return `No running language server has '${file}' in its project: ${start}, or pass a file of the running project.`;
    }
    const languageId = this.getLanguageId(project);
    if (!languageId) {
      return 'Language server not found.';
    }
    return this.sendRequest(languageId, project, method, params, signal, counted);
  }

  /**
   * Gracefully shuts down all running language servers
   * 
   * Stops all server connections concurrently, allowing each to complete
   * its shutdown sequence including LSP shutdown requests and process cleanup.
   * 
   * @returns {Promise<void>} Promise that resolves when all server shutdowns complete or fail
   */
  async shutdown(): Promise<void> {
    const shutdown = Array.from(this.connections.keys()).map(project => {
      return this.stopServer(project);
    });
    await Promise.allSettled(shutdown);
  }

  /**
   * Starts a language server process for a specific language and project
   * 
   * Spawns child process, creates JSON-RPC connection, initializes LSP protocol,
   * sets up file caching, and configures process lifecycle handlers.
   * Prevents duplicate server instances for the same language. Only the process
   * spawned here is tracked, by its pid, so another process running the same
   * command, such as an editor's language server, is left alone.
   * 
   * @param {string} languageId - Language identifier for server configuration lookup
   * @param {string} [project] - Optional project name to start, defaults to first configured project
   * @returns {Promise<Response>} Standardized response with server startup details and timing
   */
  async startServer(languageId: string, project?: string): Promise<Response> {
    const result = this.checkConfig(languageId, project ?? await this.getDefaultProject(languageId));
    if ('content' in result) {
      return result;
    }
    const { config } = result;
    if (this.projectId.has(languageId)) {
      const runningProject = this.projectId.get(languageId);
      return this.response(`Language server '${languageId}' with '${runningProject}' project is already running${config.project.name === runningProject ? '' : `: restart_server with project '${config.project.name}' switches it`}.`);
    }
    try {
      const logMessage = 'Server start initiated: spawning language server process';
      this.logger.log({ languageId, level: 'debug', message: logMessage });
      const timer = Date.now();
      if (config.server.init?.length) {
        for (const command of config.server.init) {
          try {
            await this.execAsync(command, {
              cwd: config.project.path,
              env: { ...process.env, ...config.server.env },
              timeout: config.server.settings.timeoutMs
            });
          } catch (error) {
            return this.response(`Initialization failed for '${languageId}' language server: ${error}`);
          }
        }
      }
      this.stderrTail.delete(config.project.name);
      const childProcess = spawn(config.server.command, config.server.args, {
        cwd: config.project.path,
        env: { ...process.env, ...config.server.env },
        stdio: ['pipe', 'pipe', 'pipe']
      });
      if (!childProcess.stdout || !childProcess.stdin || !childProcess.stderr) {
        return this.response(`Failed to create stdio pipes for '${languageId}' language server.`);
      }
      const connection = this.createConnection(languageId, childProcess);
      const serverConnection: ServerConnection = {
        connection,
        initialized: false,
        process: childProcess,
        name: config.project.name
      };
      this.projectId.set(languageId, config.project.name);
      this.connections.set(config.project.name, serverConnection);
      this.serverStartTimes.set(config.project.name, timer);
      this.setProcessHandlers(config.project.name, childProcess);
      await this.initializeServer(languageId, config.project.name);
      await this.recordStart(languageId, config.project.name, childProcess.pid);
      const elapsed = Date.now() - timer;
      const message = `Successfully started '${languageId}' language server with '${config.project.name}' project.`;
      return this.response(message, false, {
        languageId,
        project: config.project.name,
        path: config.project.path,
        pid: childProcess.pid,
        time: `${elapsed}ms`
      });
    } catch (error) {
      const name = config.project.name;
      const failed = this.connections.get(name);
      if (failed && !failed.process.killed && failed.process.exitCode === null) {
        failed.process.kill('SIGKILL');
      }
      if (this.projectId.get(languageId) === name) {
        this.projectId.delete(languageId);
      }
      this.connections.delete(name);
      this.serverStartTimes.delete(name);
      const wrote = this.stderrTail.get(name) ?? [];
      this.stderrTail.delete(name);
      const message = error instanceof Error ? error.message : String(error);
      const lines = [`Failed to start '${languageId}' language server: ${message}`];
      if (wrote.length) {
        lines.push('It wrote:', ...wrote);
      }
      if (/tsserver\.js/.test([message, ...wrote].join('\n'))) {
        lines.push('The TypeScript of the project has no tsserver.js, as TypeScript 7 does not. Set `configuration.tsserver.path` of the language to the tsserver.js of a TypeScript 5 install, as the README shows, then start the server again.');
      }
      return this.response(lines.join('\n'));
    }
  }

  /**
   * Stops a specific language server process using graceful shutdown sequence
   * 
   * Sends LSP shutdown request and exit notification, then waits for the process
   * to exit for the grace period. A process still running gets SIGTERM, and one
   * still running a grace period later gets SIGKILL. The shutdown request and the
   * wait after SIGKILL are bounded too, so a hung server never blocks the stop.
   * All associated tracking data is then cleaned up.
   * 
   * @param {string} project - Project name identifying the server connection to stop
   * @returns {Promise<void>} Promise that resolves when complete shutdown and cleanup finish
   */
  async stopServer(project: string): Promise<void> {
    const serverConnection = this.connections.get(project);
    if (!serverConnection) {
      return;
    }
    const languageId = this.getLanguageId(project);
    if (languageId) {
      const logMessage = 'Server shutdown started: sending LSP ShutdownRequest';
      this.logger.log({ languageId, level: 'debug', message: logMessage });
    }
    if (languageId) {
      try {
        const tokenSource = new CancellationTokenSource();
        const timer = setTimeout(() => tokenSource.cancel(), Client.shutdownWaitMs);
        try {
          await serverConnection.connection.sendRequest(ShutdownRequest.method, {}, tokenSource.token);
        } finally {
          clearTimeout(timer);
          tokenSource.dispose();
        }
        const logMessage = 'LSP ShutdownRequest completed: waiting for grace period';
        this.logger.log({ languageId, level: 'debug', message: logMessage });
      } catch (error) {
        const logMessage = `LSP ShutdownRequest failed: ${error}`;
        this.logger.log({ languageId, level: 'debug', message: logMessage });
      }
      this.projectId.delete(languageId);
    }
    this.deleteProjectPath(project);
    serverConnection.connection.sendNotification(ExitNotification.method, {});
    serverConnection.connection.dispose();
    const gracePeriod = languageId ? this.config.getServerConfig(languageId).settings.shutdownGracePeriodMs : Client.shutdownWaitMs;
    if (!(await this.waitForExit(serverConnection.process, gracePeriod))) {
      serverConnection.process.kill('SIGTERM');
      if (!(await this.waitForExit(serverConnection.process, gracePeriod))) {
        serverConnection.process.kill('SIGKILL');
        await this.waitForExit(serverConnection.process, Client.shutdownWaitMs);
      }
    }
    await this.recordStop(languageId, serverConnection.process.pid);
    serverConnection.process.stdin?.destroy();
    serverConnection.process.stdout?.destroy();
    serverConnection.process.stderr?.destroy();
    this.connections.delete(project);
    this.openedFiles.delete(project);
    this.projectFiles.delete(project);
    this.serverStartTimes.delete(project);
    if (languageId) {
      const logMessage = 'Server shutdown completed: process terminated and cleanup finished';
      this.logger.log({ languageId, level: 'info', message: logMessage });
    }
  }
}
