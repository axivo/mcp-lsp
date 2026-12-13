/**
 * MCP Server implementation
 *
 * @module server/mcp
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { McpServer, type ServerContext } from '@modelcontextprotocol/server';
import { memorySkillFiles, type SkillCatalog, SkillsExtension } from '@modelcontextprotocol/server/ext/skills';
import { dirname, relative, resolve } from 'node:path';
import {
  CodeActionParams,
  CodeActionRequest,
  CodeActionResolveRequest,
  CompletionRequest,
  CompletionResolveRequest,
  DefinitionRequest,
  DocumentColorRequest,
  DocumentDiagnosticRequest,
  DocumentFormattingRequest,
  DocumentHighlightRequest,
  DocumentLinkRequest,
  DocumentLinkResolveRequest,
  DocumentRangeFormattingRequest,
  DocumentSymbolRequest,
  FoldingRangeRequest,
  HoverRequest,
  ImplementationRequest,
  InlayHintParams,
  InlayHintRequest,
  InlayHintResolveRequest,
  LinkedEditingRangeParams,
  LinkedEditingRangeRequest,
  Location,
  ReferenceParams,
  ReferencesRequest,
  RenameParams,
  RenameRequest,
  SelectionRangeParams,
  SelectionRangeRequest,
  SemanticTokensParams,
  SemanticTokensRequest,
  ServerCapabilities,
  SignatureHelpRequest,
  TextDocumentPositionParams,
  TypeDefinitionRequest,
  TypeHierarchyItem,
  TypeHierarchyPrepareParams,
  TypeHierarchyPrepareRequest,
  TypeHierarchySubtypesRequest,
  TypeHierarchySupertypesRequest,
  WorkspaceSymbolParams,
  WorkspaceSymbolRequest
} from 'vscode-languageserver-protocol';
import { z } from 'zod';
import { Answer, Reply } from './answer.js';
import { Client, Response } from './client.js';
import { Config } from './config.js';
import { Graph, type Progress } from './graph.js';
import { Logger } from './logger.js';
import { Notes } from './note.js';
import { Skill } from './skill.js';
import type { Store } from './store.js';
import { Symbols, type Target } from './symbol.js';
import { McpTool } from './tool.js';
import { Uri } from './uri.js';

/**
 * Input of a tool, inferred from its Zod input schema
 */
type Input<K extends ToolName> = z.output<ReturnType<McpTool[K]>['inputSchema']>;

/**
 * Runtime status of a language server
 *
 * @property {string} status - Server state
 * @property {string} uptime - Uptime in milliseconds, as text
 * @property {string} [error] - Error message, present when the status is `error`
 * @property {string} [languageId] - Language identifier
 * @property {number} [pid] - Process id of the language server
 * @property {string} [project] - Project the language server runs
 */
type ServerStatus = {
  error?: string;
  languageId?: string;
  pid?: number;
  project?: string;
  status: 'error' | 'ready' | 'starting' | 'stopped' | 'unconfigured';
  uptime: string;
};

/**
 * Tools of one LSP capability and whether the language server supports it
 *
 * @property {boolean} supported - Whether the language server supports the capability
 * @property {ToolListing[]} tools - Tools that use the capability
 */
type SupportedTools = {
  supported: boolean;
  tools: ToolListing[];
};

/**
 * LSP capability a tool needs, with the tool's name and definition
 *
 * @property {string} capability - LSP server capability name, or `serverOperations`
 * @property {ToolListing} tool - Tool name, description, input schema and usage
 */
type ToolCapabilities = {
  capability: string;
  tool: ToolListing;
};

/**
 * A tool as `get_server_capabilities` lists it
 */
type ToolListing = {
  _meta?: { usage: string[] };
  description: string;
  inputSchema: Record<string, unknown>;
  name: string;
};

/**
 * Names of the methods of `McpTool` that define a tool
 */
type ToolName = keyof McpTool;

/**
 * Database the server reads its languages and projects from
 *
 * @property {string} [file] - lsp.json file `update` imports, `LSP_FILE_PATH`
 * @property {string[]} missing - Projects with no checkout on this computer
 * @property {Store} store - Database access
 */
export type Database = {
  file?: string;
  missing: string[];
  store: Store;
};

/**
 * MCP Server implementation bridging LSP servers with Model Context Protocol
 *
 * Provides language server operations through MCP tools, managing request
 * routing and capability-based tool discovery. `createServer()` builds a
 * fresh `McpServer` on every call, as `serveStdio` may call its factory more
 * than once per connection, while the `Client` and its language server
 * processes are made once and shared.
 *
 * @class Mcp
 */
export class Mcp {
  private client: Client;
  private config: Config;
  private database: Database | undefined;
  private graph: Graph;
  private limit: number;
  private logger: Logger;
  private notes: Notes;
  private query: string;
  private skills: SkillCatalog | undefined;
  private symbols: Symbols;
  private tool: McpTool;
  /**
   * The LSP capability each tool needs, and the `McpTool` method that defines it
   */
  private static readonly tools: Record<string, { capability: string; method: ToolName }> = {
    find_symbol: { capability: 'workspaceSymbolProvider', method: 'findSymbol' },
    get_changes: { capability: 'documentSymbolProvider', method: 'getChanges' },
    get_code_actions: { capability: 'codeActionProvider', method: 'getCodeActions' },
    get_completions: { capability: 'completionProvider', method: 'getCompletions' },
    get_diagnostics: { capability: 'diagnosticProvider', method: 'getDiagnostics' },
    get_editor_feature: { capability: 'textDocumentSync', method: 'getEditorFeature' },
    get_hotspots: { capability: 'referencesProvider', method: 'getHotspots' },
    get_hover: { capability: 'hoverProvider', method: 'getHover' },
    get_impact: { capability: 'referencesProvider', method: 'getImpact' },
    get_implementations: { capability: 'implementationProvider', method: 'getImplementations' },
    get_inlay_hints: { capability: 'inlayHintProvider', method: 'getInlayHints' },
    get_links: { capability: 'documentLinkProvider', method: 'getLinks' },
    get_notes: { capability: 'documentSymbolProvider', method: 'getNotes' },
    get_overview: { capability: 'documentSymbolProvider', method: 'getOverview' },
    get_project_files: { capability: 'serverOperations', method: 'getProjectFiles' },
    get_project_symbols: { capability: 'workspaceSymbolProvider', method: 'getProjectSymbols' },
    get_server_capabilities: { capability: 'serverOperations', method: 'getServerCapabilities' },
    get_server_projects: { capability: 'serverOperations', method: 'getServerProjects' },
    get_server_status: { capability: 'serverOperations', method: 'getServerStatus' },
    get_signature: { capability: 'signatureHelpProvider', method: 'getSignature' },
    get_symbol: { capability: 'workspaceSymbolProvider', method: 'getSymbol' },
    get_symbol_definitions: { capability: 'definitionProvider', method: 'getSymbolDefinitions' },
    get_symbol_references: { capability: 'referencesProvider', method: 'getSymbolReferences' },
    get_symbols: { capability: 'documentSymbolProvider', method: 'getSymbols' },
    get_tests: { capability: 'referencesProvider', method: 'getTests' },
    get_trace: { capability: 'callHierarchyProvider', method: 'getTrace' },
    get_type_definitions: { capability: 'typeDefinitionProvider', method: 'getTypeDefinitions' },
    get_type_hierarchy: { capability: 'typeHierarchyProvider', method: 'getTypeHierarchy' },
    preview_format: { capability: 'documentFormattingProvider', method: 'previewFormat' },
    preview_range_format: { capability: 'documentRangeFormattingProvider', method: 'previewRangeFormat' },
    preview_rename: { capability: 'renameProvider', method: 'previewRename' },
    restart_server: { capability: 'serverOperations', method: 'restartServer' },
    save_note: { capability: 'documentSymbolProvider', method: 'saveNote' },
    start_server: { capability: 'serverOperations', method: 'startServer' },
    stop_server: { capability: 'serverOperations', method: 'stopServer' },
    update: { capability: 'serverOperations', method: 'update' },
    withdraw_note: { capability: 'serverOperations', method: 'withdrawNote' }
  };

  /**
   * Creates a new Mcp instance around a shared client
   *
   * @param {Client} client - Language server client, shared by every server the factory builds
   * @param {Config} config - Validated configuration instance
   * @param {Logger} logger - Logger, the sink of the SDK diagnostics and of the language server logs
   * @param {number} limit - Default pagination limit for paginated tool results
   * @param {string} query - Default workspace symbol query
   * @param {Database} [database] - Database of the languages and projects, when a settings file names one
   */
  constructor(client: Client, config: Config, logger: Logger, limit: number, query: string, database?: Database) {
    this.client = client;
    this.config = config;
    this.database = database;
    this.limit = limit;
    this.logger = logger;
    this.query = query;
    this.symbols = new Symbols(client);
    this.graph = new Graph(client, this.symbols, database?.store);
    this.notes = new Notes(client, this.symbols, database?.store);
    this.tool = new McpTool(limit, query);
  }

  /**
   * Turns the locations of a language server answer into readable lines
   *
   * Each location shows as a path relative to the project, a line counted
   * from 1 and the line of code. An answer that is not a location, such as
   * an error message, is returned as it is.
   *
   * @private
   * @param {string} filePath - File the request was about
   * @param {number} line - Zero-based line the request was about
   * @param {unknown} result - Language server answer
   * @param {string} what - What was searched, such as `references`
   * @param {string} none - Line written when nothing was found
   * @returns {unknown} Readable lines, or the answer as it was
   */
  private answerLocations(filePath: string, line: number, result: unknown, what: string, none: string): unknown {
    if (typeof result === 'string' || !Answer.isLocations(result)) {
      return result;
    }
    const project = this.client.getProjectRoot(filePath);
    const places = Answer.getPlaces(result, project?.path);
    const file = project ? relative(project.path, resolve(filePath)) : filePath;
    const where = project ? ` in project '${project.name}'` : '';
    return new Reply(Answer.write(places, `${what} of the symbol at ${file}:${line + 1}${where}`, none), result);
  }

  /**
   * Generates capability-based tools map for MCP tool exposure
   *
   * Maps LSP server capabilities to available MCP tools, creating a dynamic
   * tool registry based on what the current language server actually supports.
   *
   * @private
   * @param {ServerCapabilities} capabilities - LSP server capabilities from initialization
   * @param {ToolCapabilities[]} toolCapabilities - Available tool-to-capability mappings
   * @returns {Record<string, SupportedTools>} Capability-keyed mapping of supported tools
   */
  private generateToolsMap(capabilities: ServerCapabilities, toolCapabilities: ToolCapabilities[]): Record<string, SupportedTools> {
    const server = new Map<string, ToolListing[]>();
    const toolsMap: Record<string, SupportedTools> = {};
    for (const { tool, capability } of toolCapabilities) {
      const tools = server.get(capability) ?? [];
      tools.push(tool);
      server.set(capability, tools);
    }
    for (const [capability, value] of Object.entries(capabilities)) {
      if (value) {
        const tools = server.get(capability);
        toolsMap[capability] = tools ? { supported: true, tools } : { supported: false, tools: [] };
      }
    }
    const serverOperations = server.get('serverOperations');
    if (serverOperations && serverOperations.length) {
      toolsMap['serverOperations'] = { supported: true, tools: serverOperations };
    }
    return toolsMap;
  }

  /**
   * Gets the formatting options of the project a file belongs to
   *
   * The project's `preferences` in lsp.json or the database set the indent,
   * two spaces unless set, so a preview matches how the team writes code.
   *
   * @private
   * @param {string} filePath - File to format
   * @returns {{ insertSpaces: boolean; tabSize: number }} Formatting options sent to the language server
   */
  private getFormattingOptions(filePath: string): { insertSpaces: boolean; tabSize: number } {
    const preferences = this.client.getProjectRoot(filePath)?.preferences;
    return { insertSpaces: preferences?.insertSpaces ?? true, tabSize: preferences?.tabSize ?? 2 };
  }

  /**
   * Gets the item an editor feature resolves
   *
   * @private
   * @param {object} args - Editor feature arguments
   * @returns {Record<string, unknown>} The item
   * @throws {TypeError} When no item is given
   */
  private getItem(args: Input<'getEditorFeature'>): Record<string, unknown> {
    if (!args.item) {
      throw new TypeError(`Pass the \`item\` to resolve for the '${args.feature}' feature`);
    }
    return args.item;
  }

  /**
   * Builds the progress reporter of a tool call, when the client asked for progress
   *
   * A client asks by sending a `progressToken`. Each step of a walk then
   * reaches it as a `notifications/progress` notification. A failed
   * notification never fails the walk.
   *
   * @private
   * @param {ServerContext} ctx - Request context
   * @returns {Progress | undefined} The reporter, or nothing when no token was sent
   */
  private getProgress(ctx: ServerContext): Progress | undefined {
    const token = ctx.mcpReq._meta?.progressToken;
    if (token === undefined) {
      return undefined;
    }
    return (progress, total, message) => {
      ctx.mcpReq.notify({ method: 'notifications/progress', params: { message, progress, progressToken: token, ...(total === undefined ? {} : { total }) } }).catch(() => undefined);
    };
  }

  /**
   * Finds what a tool call is about: a symbol by name, or a position or range in a file
   *
   * @private
   * @param {object} args - Tool arguments with `file_path` and either `symbol`, `line` and `character`, or a start and end
   * @param {AbortSignal} signal - Cancels the language server requests
   * @returns {Promise<Target | string>} The file, position and range, or a readable answer when the name matches none or several symbols
   * @throws {TypeError} When neither a symbol nor a whole position is given
   */
  private async getTarget(args: { character?: number; end_character?: number; end_line?: number; file_path: string; line?: number; start_character?: number; start_line?: number; symbol?: string }, signal: AbortSignal): Promise<Target | string> {
    if (args.symbol) {
      return await this.symbols.resolve(args.file_path, args.symbol, signal);
    }
    if (args.line !== undefined && args.character !== undefined) {
      const position = { character: args.character - 1, line: args.line - 1 };
      return { file: resolve(args.file_path), name: '', position, range: { end: position, start: position } };
    }
    if (args.start_line !== undefined && args.start_character !== undefined && args.end_line !== undefined && args.end_character !== undefined) {
      const start = { character: args.start_character - 1, line: args.start_line - 1 };
      return { file: resolve(args.file_path), name: '', position: start, range: { end: { character: args.end_character - 1, line: args.end_line - 1 }, start } };
    }
    const position = 'start_line' in args || 'end_line' in args ? '`start_line`, `start_character`, `end_line` and `end_character`' : 'both `line` and `character`';
    throw new TypeError(`Pass \`symbol\`, or ${position}`);
  }

  /**
   * Gets the capability and the definition of every tool, as `get_server_capabilities` lists them
   *
   * @private
   * @returns {ToolCapabilities[]} Tool-to-capability mappings
   */
  private getToolCapabilities(): ToolCapabilities[] {
    return Object.entries(Mcp.tools).map(([name, { capability, method }]) => {
      const config: { _meta?: { usage: string[] }; description: string; inputSchema: z.ZodType } = this.tool[method]();
      const tool: ToolListing = { name, description: config.description, inputSchema: z.toJSONSchema(config.inputSchema, { io: 'input' }) };
      if (config._meta) {
        tool._meta = config._meta;
      }
      return { capability, tool };
    });
  }

  /**
   * Says that the language server answered nothing, naming where it was asked
   *
   * The protocol answers null when a server has nothing for a position, like
   * signature help outside a call or a hover on an external command. 1.1.0
   * passed the bare `null` on, which reads like a failure. The sentence names
   * the place and adds no guess at why.
   *
   * @private
   * @param {string} name - Name of the tool
   * @param {unknown} input - Tool arguments
   * @returns {string} One sentence
   */
  private getNothing(name: string, input: unknown): string {
    const args = (input ?? {}) as { character?: number; file_path?: string; line?: number; symbol?: string };
    const file = args.file_path ? relative(this.client.getProjectRoot(args.file_path)?.path ?? dirname(resolve(args.file_path)), resolve(args.file_path)) : undefined;
    const where = file === undefined ? '' : args.symbol ? ` for '${args.symbol}' in ${file}` : args.line !== undefined ? ` at ${file}:${args.line}${args.character !== undefined ? `:${args.character}` : ''}` : ` for ${file}`;
    return `${name} found nothing${where}: the language server returned nothing for it.`;
  }

  /**
   * Wraps a tool handler so its answer is readable text with the raw answer beside it
   *
   * 1.1.0 sent the language server's answer as JSON text, with a `Response`
   * stringified inside it, because tool results then had no structured part.
   * The text is now what the agent reads, lines counted from 1, and the answer
   * as the protocol sent it goes in `structuredContent.result`, which every
   * tool's `outputSchema` describes. A handler returns a `Reply`, a raw answer,
   * a `Response` or a plain message; a message has nothing structured beside
   * it. A thrown error becomes an `isError: true` result, and a call the client
   * cancelled says so.
   *
   * @private
   * @param {string} name - Name of the tool
   * @param {Function} handler - Tool handler
   * @returns {Function} Handler with the same arguments, answering a tool result
   */
  private guard<A extends unknown[]>(name: string, handler: (...args: A) => Promise<unknown>): (...args: A) => Promise<{ content: { text: string; type: 'text' }[]; structuredContent: { result?: unknown } }> {
    const answer = (text: string, structured: { result?: unknown } = {}) => ({ content: [{ type: 'text' as const, text }], structuredContent: structured });
    return async (...args: A) => {
      try {
        const result = await handler(...args);
        if (result instanceof Reply) {
          return answer(result.text, { result: result.result });
        }
        if (result === null || result === undefined) {
          return answer(this.getNothing(name, args[0]), { result: null });
        }
        if (typeof result === 'string') {
          return answer(result);
        }
        if (Mcp.isResponse(result)) {
          const text = result.content.map((item) => item.text).join('\n');
          return result.data === undefined ? answer(text) : answer(`${text}\n${JSON.stringify(Answer.fromOne(result.data))}`, { result: result.data });
        }
        return answer(JSON.stringify(Answer.fromOne(result)), { result });
      } catch (error) {
        const signal = (args[1] as ServerContext | undefined)?.mcpReq?.signal;
        if (signal?.aborted) {
          throw new Error(`Tool '${name}' was cancelled by the client`, { cause: error });
        }
        throw new Error(`Tool '${name}' failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    };
  }

  /**
   * Tells a bridge `Response` from a language server answer
   *
   * @private
   * @static
   * @param {unknown} value - Handler result
   * @returns {boolean} True for an object with only `content` text items and an optional `data`
   */
  private static isResponse(value: unknown): value is Response {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false;
    }
    const keys = Object.keys(value);
    const content = (value as { content?: unknown }).content;
    return keys.every((key) => key === 'content' || key === 'data') && Array.isArray(content) && content.every((item) => (item as { type?: unknown })?.type === 'text' && typeof (item as { text?: unknown }).text === 'string');
  }

  /**
   * Finds a symbol by name, with near names labelled as near
   *
   * @private
   * @param {object} args - Tool arguments
   * @param {ServerContext} ctx - Request context, its signal cancels the walk
   * @returns {Promise<string>} Answer lines
   */
  private async handleFindSymbol(args: Input<'findSymbol'>, ctx: ServerContext): Promise<unknown> {
    return await this.graph.find(args.language_id, args.query, ctx.mcpReq.signal);
  }

  /**
   * Lists the symbols a branch changes and how many callers each has
   *
   * @private
   * @param {object} args - Tool arguments
   * @param {ServerContext} ctx - Request context, its signal cancels the walk
   * @returns {Promise<string>} Answer lines
   */
  private async handleGetChanges(args: Input<'getChanges'>, ctx: ServerContext): Promise<unknown> {
    return await this.graph.changes(args.language_id, args.base, args.limit, ctx.mcpReq.signal, this.getProgress(ctx));
  }

  /**
   * Retrieves code actions and quick fixes at cursor position
   *
   * Requests automated refactoring suggestions, error fixes, and code improvements
   * from language server diagnostics.
   *
   * @private
   * @param {object} args - Position and file context for code action discovery
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<CodeAction[] | string>} Array of available code actions or error message
   */
  private async handleGetCodeActions(args: Input<'getCodeActions'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: CodeActionParams = {
      context: { diagnostics: [] },
      range: {
        start: target.position,
        end: target.position
      },
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    return await this.client.sendServerRequest(target.file, CodeActionRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Resolves additional details for a code action item
   *
   * Fetches complete edit operations, command details, and workspace changes
   * for a previously retrieved code action.
   *
   * @private
   * @param {object} args - File context and code action item to resolve
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<CodeAction | string>} Resolved code action with full details or error message
   */
  private async handleGetCodeResolves(args: Input<'getEditorFeature'>, ctx: ServerContext): Promise<unknown> {
    return await this.client.sendServerRequest(args.file_path, CodeActionResolveRequest.method, this.getItem(args), ctx.mcpReq.signal);
  }

  /**
   * Extracts color definitions and references from document
   *
   * Identifies color values (hex, rgb, hsl) and their locations for color picker integration.
   *
   * @private
   * @param {object} args - File path for color extraction
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<ColorInformation[] | string>} Array of color information or error message
   */
  private async handleGetColors(args: Input<'getEditorFeature'>, ctx: ServerContext): Promise<unknown> {
    const params = {
      textDocument: { uri: Uri.fromPath(args.file_path) }
    };
    return await this.client.sendServerRequest(args.file_path, DocumentColorRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Retrieves code completions and IntelliSense suggestions at cursor position
   *
   * Provides context-aware code completion including symbols, keywords, snippets,
   * and documentation for enhanced developer productivity.
   *
   * @private
   * @param {object} args - Position and file context for completion discovery
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<CompletionItem[] | string>} Array of completion suggestions or error message
   */
  private async handleGetCompletions(args: Input<'getCompletions'>, ctx: ServerContext): Promise<unknown> {
    const timer = Date.now();
    const params: TextDocumentPositionParams = {
      position: { character: args.character - 1, line: args.line - 1 },
      textDocument: { uri: Uri.fromPath(args.file_path) }
    };
    const fullResult = await this.client.sendServerRequest(args.file_path, CompletionRequest.method, params, ctx.mcpReq.signal);
    if (typeof fullResult === 'string' || !Array.isArray(fullResult)) {
      return this.client.response(fullResult);
    }
    const description = `Showing completions for '${args.file_path}' file.`;
    const elapsed = Date.now() - timer;
    return this.paginatedResponse(fullResult, args, description, {
      file_path: args.file_path,
      time: `${elapsed}ms`
    });
  }

  /**
   * Extracts diagnostics from document
   *
   * Identifies errors, warnings, and info messages for code quality
   * analysis and validation feedback.
   *
   * @private
   * @param {object} args - File path for diagnostic extraction
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<Diagnostic[] | string>} Array of diagnostics or error message
   */
  private async handleGetDiagnostics(args: Input<'getDiagnostics'>, ctx: ServerContext): Promise<unknown> {
    const params = {
      textDocument: { uri: Uri.fromPath(args.file_path) }
    };
    return await this.client.sendServerRequest(args.file_path, DocumentDiagnosticRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Runs one of the language server features made for code editors
   *
   * Ten features an agent rarely needs sit behind this one tool, so the tool
   * list stays short. Each feature keeps the handler it had as its own tool.
   *
   * @private
   * @param {object} args - Feature name, file and what the feature needs
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<unknown>} What the feature answers
   */
  private async handleGetEditorFeature(args: Input<'getEditorFeature'>, ctx: ServerContext): Promise<unknown> {
    const features: Record<Input<'getEditorFeature'>['feature'], (args: Input<'getEditorFeature'>, ctx: ServerContext) => Promise<unknown>> = {
      code_action_resolve: this.handleGetCodeResolves,
      colors: this.handleGetColors,
      completion_resolve: this.handleGetResolves,
      document_link_resolve: this.handleGetLinkResolves,
      folding_ranges: this.handleGetFoldingRanges,
      highlights: this.handleGetHighlights,
      inlay_hint_resolve: this.handleGetInlayHint,
      linked_editing_range: this.handleGetLinkedEditingRange,
      selection_range: this.handleGetSelectionRange,
      semantic_tokens: this.handleGetSemanticTokens
    };
    return await features[args.feature].call(this, args, ctx);
  }

  /**
   * Identifies collapsible code sections for editor folding
   *
   * Analyzes document structure to find foldable regions like functions,
   * classes, blocks, and comments for improved code navigation.
   *
   * @private
   * @param {object} args - File path for folding range analysis
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<FoldingRange[] | string>} Array of foldable ranges or error message
   */
  private async handleGetFoldingRanges(args: Input<'getEditorFeature'>, ctx: ServerContext): Promise<unknown> {
    const params = {
      textDocument: { uri: Uri.fromPath(args.file_path) }
    };
    return await this.client.sendServerRequest(args.file_path, FoldingRangeRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Highlights all occurrences of symbol at cursor position
   *
   * Finds and highlights all references to the symbol under cursor
   * for visual identification and navigation assistance.
   *
   * @private
   * @param {object} args - Position and file context for symbol highlighting
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<DocumentHighlight[] | string>} Array of highlight ranges or error message
   */
  private async handleGetHighlights(args: Input<'getEditorFeature'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: TextDocumentPositionParams = {
      position: target.position,
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    return await this.client.sendServerRequest(target.file, DocumentHighlightRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Lists the most imported files and the most referenced symbols in them
   *
   * @private
   * @param {object} args - Tool arguments
   * @param {ServerContext} ctx - Request context, its signal cancels the walk
   * @returns {Promise<string>} Answer lines
   */
  private async handleGetHotspots(args: Input<'getHotspots'>, ctx: ServerContext): Promise<unknown> {
    return await this.graph.hotspots(args.language_id, args.limit, ctx.mcpReq.signal, this.getProgress(ctx));
  }

  /**
   * Hovers over the first use of a symbol, for servers that show nothing on its declaration
   *
   * bash-language-server answers a hover on a function's name where it is
   * called, and null where it is declared. A hover asked by `symbol` then
   * tries the first reference that is not the declaration.
   *
   * @private
   * @param {Target} target - Symbol whose declaration gave no hover
   * @param {AbortSignal} signal - Signal of the tool call
   * @returns {Promise<string | undefined>} Text of the hover at the first use, or undefined
   */
  private async getHoverAtUse(target: Target, signal: AbortSignal): Promise<string | undefined> {
    const references = await this.client.sendServerRequest(target.file, ReferencesRequest.method, {
      context: { includeDeclaration: false },
      position: target.position,
      textDocument: { uri: Uri.fromPath(target.file) }
    }, signal);
    if (!Array.isArray(references)) {
      return undefined;
    }
    const use = (references as Location[]).find((item) => item.range.start.line !== target.position.line || Uri.toPath(item.uri) !== target.file);
    if (!use) {
      return undefined;
    }
    const hover = await this.client.sendServerRequest(Uri.toPath(use.uri), HoverRequest.method, { position: use.range.start, textDocument: { uri: use.uri } }, signal);
    return Answer.getError(hover) === undefined ? Answer.getHoverText(hover) : undefined;
  }

  /**
   * Retrieves hover information and documentation at cursor position
   *
   * Provides type information, documentation, and contextual details
   * for symbols, functions, and variables under the cursor.
   *
   * @private
   * @param {object} args - Position and file context for hover information
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<unknown>} The signature and documentation as lines, with the notes line, or the error message
   */
  private async handleGetHover(args: Input<'getHover'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: TextDocumentPositionParams = {
      position: target.position,
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    const result = await this.client.sendServerRequest(target.file, HoverRequest.method, params, ctx.mcpReq.signal);
    if (Answer.getError(result) !== undefined) {
      return result;
    }
    const project = this.client.getProjectRoot(target.file);
    const file = project ? relative(project.path, resolve(target.file)) : target.file;
    let start = (result as { range?: { start: { line: number } } } | null)?.range?.start.line ?? target.position.line;
    let text = Answer.getHoverText(result);
    if (!text && args.symbol) {
      text = await this.getHoverAtUse(target, ctx.mcpReq.signal);
      start = target.position.line;
    }
    const noteLine = args.symbol ? await this.notes.line(target, ctx.mcpReq.signal) : undefined;
    const lines = text ? [[`${file}:${start + 1}`, args.symbol ?? Answer.getWord(target.file, target.position)].filter(Boolean).join(' '), text] : [`The language server has nothing to show at ${file}:${target.position.line + 1}.`];
    return new Reply([...lines, ...(noteLine ? [noteLine] : [])].join('\n'), result);
  }

  /**
   * Lists what reaches a symbol, its callers walked to a depth and its other references
   *
   * @private
   * @param {object} args - Tool arguments
   * @param {ServerContext} ctx - Request context, its signal cancels the walk
   * @returns {Promise<string>} Answer lines
   */
  private async handleGetImpact(args: Input<'getImpact'>, ctx: ServerContext): Promise<unknown> {
    return await this.graph.impact(args.language_id, args.symbol, args.file_path, args.depth, ctx.mcpReq.signal, this.getProgress(ctx), (target) => this.notes.line(target, ctx.mcpReq.signal));
  }

  /**
   * Finds all implementations of interface or abstract method at cursor
   *
   * Locates concrete implementations of abstract methods, interface methods,
   * or virtual functions for navigation and analysis.
   *
   * @private
   * @param {object} args - Position and file context for implementation search
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<Location[] | string>} Array of implementation locations or error message
   */
  private async handleGetImplementations(args: Input<'getImplementations'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: TextDocumentPositionParams = {
      position: target.position,
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    const result = await this.client.sendServerRequest(target.file, ImplementationRequest.method, params, ctx.mcpReq.signal);
    return this.answerLocations(target.file, target.position.line, result, 'implementations', 'No implementation found.');
  }

  /**
   * Resolves additional details for an inlay hint item
   *
   * Fetches complete information for inlay hints including tooltips,
   * click actions, and extended documentation.
   *
   * @private
   * @param {object} args - File context and inlay hint item to resolve
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<InlayHint | string>} Resolved inlay hint with full details or error message
   */
  private async handleGetInlayHint(args: Input<'getEditorFeature'>, ctx: ServerContext): Promise<unknown> {
    return await this.client.sendServerRequest(args.file_path, InlayHintResolveRequest.method, this.getItem(args), ctx.mcpReq.signal);
  }

  /**
   * Retrieves inline type annotations and parameter hints for code range
   *
   * Provides visual type hints, parameter names, and return types
   * directly in the editor for improved code readability.
   *
   * @private
   * @param {object} args - Range and file context for hint analysis
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<InlayHint[] | string>} Array of inlay hints or error message
   */
  private async handleGetInlayHints(args: Input<'getInlayHints'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: InlayHintParams = {
      range: target.range,
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    return await this.client.sendServerRequest(target.file, InlayHintRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Resolves target URL for a document link item
   *
   * Fetches the actual target URL for clickable links within documents,
   * enabling navigation to external resources and file references.
   *
   * @private
   * @param {object} args - File context and document link item to resolve
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<DocumentLink | string>} Resolved document link with target or error message
   */
  private async handleGetLinkResolves(args: Input<'getEditorFeature'>, ctx: ServerContext): Promise<unknown> {
    return await this.client.sendServerRequest(args.file_path, DocumentLinkResolveRequest.method, this.getItem(args), ctx.mcpReq.signal);
  }

  /**
   * Finds related ranges that should be edited simultaneously
   *
   * Identifies linked editing ranges where changes to one location
   * should automatically apply to related locations (e.g., HTML tag pairs).
   *
   * @private
   * @param {object} args - Position and file context for linked range discovery
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<LinkedEditingRanges | string>} Linked editing ranges or error message
   */
  private async handleGetLinkedEditingRange(args: Input<'getEditorFeature'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: LinkedEditingRangeParams = {
      position: target.position,
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    return await this.client.sendServerRequest(target.file, LinkedEditingRangeRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Extracts clickable links and references from document
   *
   * Scans document for URLs, file references, and other clickable links
   * that can be navigated or opened in external applications.
   *
   * @private
   * @param {object} args - File path for link extraction
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<DocumentLink[] | string>} Array of document links or error message
   */
  private async handleGetLinks(args: Input<'getLinks'>, ctx: ServerContext): Promise<unknown> {
    const params = {
      textDocument: { uri: Uri.fromPath(args.file_path) }
    };
    return await this.client.sendServerRequest(args.file_path, DocumentLinkRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Lists the notes on a symbol, a file or the project
   *
   * @private
   * @param {object} args - Tool arguments
   * @param {ServerContext} ctx - Request context, its signal cancels the language server requests
   * @returns {Promise<string>} Answer lines
   */
  private async handleGetNotes(args: Input<'getNotes'>, ctx: ServerContext): Promise<unknown> {
    return await this.notes.list(args.language_id, args.symbol, args.file_path, ctx.mcpReq.signal);
  }

  /**
   * Describes the project files and which file imports which
   *
   * @private
   * @param {object} args - Tool arguments
   * @param {ServerContext} ctx - Request context, its signal cancels the walk
   * @returns {Promise<string>} Answer lines
   */
  private async handleGetOverview(args: Input<'getOverview'>, ctx: ServerContext): Promise<unknown> {
    return await this.graph.overview(args.language_id, args.limit, ctx.mcpReq.signal, this.getProgress(ctx));
  }

  /**
   * Lists all files in the project workspace with pagination
   *
   * Retrieves cached project files discovered during server initialization,
   * with pagination support for large codebases and project path information.
   *
   * @private
   * @param {object} args - Project identification and pagination parameters
   * @returns {Promise<{data: {files: string[], path: string}, pagination: PageMetadata} | string>} Paginated file listing or error message
   */
  private async handleGetProjectFiles(args: Input<'getProjectFiles'>): Promise<unknown> {
    if (args.project !== this.client.getProjectId(args.language_id)) {
      return `Language server '${args.language_id}' for project '${args.project}' is not running.`;
    }
    const serverConfig = this.config.getServerConfig(args.language_id);
    const projectConfig = serverConfig.projects.find(id => id.name === args.project) as { name: string, path: string };
    const files = await this.client.getProjectFiles(args.language_id, args.project);
    if (!files) {
      return `No files found for '${args.project}' project in '${args.language_id}' language server.`;
    }
    const description = `Showing files for '${args.project}' project.`;
    return this.paginatedResponse(files, args, description, {
      language_id: args.language_id,
      project: args.project,
      path: projectConfig.path
    });
  }

  /**
   * Searches for symbols across entire project workspace with pagination
   *
   * Performs project-wide symbol search using workspace symbol provider,
   * with pagination support for large result sets and comprehensive metadata.
   *
   * @private
   * @param {object} args - Project identification and search parameters
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<{data: {symbols: WorkspaceSymbol[]}, pagination: PageMetadata} | string>} Paginated symbol results or error message
   */
  private async handleGetProjectSymbols(args: Input<'getProjectSymbols'>, ctx: ServerContext): Promise<unknown> {
    const timer = Date.now();
    if (args.project !== this.client.getProjectId(args.language_id)) {
      return `Language server '${args.language_id}' for project '${args.project}' is not running.`;
    }
    await this.client.loadProjectFiles(args.language_id, args.project, args.timeout);
    const params: WorkspaceSymbolParams = { query: args.query ?? this.query };
    const result = await this.client.sendRequest(args.language_id, args.project, WorkspaceSymbolRequest.method, params, ctx.mcpReq.signal);
    if (typeof result === 'string' || !Array.isArray(result)) {
      return this.client.response(result);
    }
    const description = `Showing project symbols for '${args.project}' project.`;
    const elapsed = Date.now() - timer;
    return this.paginatedResponse(result, args, description, {
      language_id: args.language_id,
      project: args.project,
      query: args.query,
      time: `${elapsed}ms`
    });
  }

  /**
   * Resolves additional details for a completion item
   *
   * Fetches extended information for completion items including documentation,
   * additional text edits, and detailed type information.
   *
   * @private
   * @param {object} args - File context and completion item to resolve
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<CompletionItem | string>} Resolved completion item with full details or error message
   */
  private async handleGetResolves(args: Input<'getEditorFeature'>, ctx: ServerContext): Promise<unknown> {
    const params = {
      ...this.getItem(args),
      uri: Uri.fromPath(args.file_path)
    };
    return await this.client.sendServerRequest(args.file_path, CompletionResolveRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Expands selection to logical code boundaries
   *
   * Intelligently expands text selection to encompass logical code units
   * like expressions, statements, blocks, and functions.
   *
   * @private
   * @param {object} args - Position and file context for selection expansion
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<SelectionRange[] | string>} Array of expanded selection ranges or error message
   */
  private async handleGetSelectionRange(args: Input<'getEditorFeature'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: SelectionRangeParams = {
      positions: [target.position],
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    return await this.client.sendServerRequest(target.file, SelectionRangeRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Extracts detailed syntax tokens for advanced highlighting and analysis
   *
   * Provides semantic token information for enhanced syntax highlighting,
   * including token types, modifiers, and positional data.
   *
   * @private
   * @param {object} args - File path for semantic token analysis
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<SemanticTokens | string>} Semantic token data or error message
   */
  private async handleGetSemanticTokens(args: Input<'getEditorFeature'>, ctx: ServerContext): Promise<unknown> {
    const params: SemanticTokensParams = {
      textDocument: { uri: Uri.fromPath(args.file_path) }
    };
    return await this.client.sendServerRequest(args.file_path, SemanticTokensRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Gets language server capabilities and available tool mappings
   *
   * Retrieves LSP server capabilities and maps them to available MCP tools,
   * providing comprehensive capability inspection and tool discovery.
   *
   * @private
   * @param {object} args - Language server identification
   * @returns {Promise<{capabilities: ServerCapabilities, tools: Record<string, SupportedTools>} | string>} Server capabilities and tools or error message
   */
  private async handleGetServerCapabilities(args: Input<'getServerCapabilities'>): Promise<unknown> {
    if (!this.config.hasServerConfig(args.language_id)) {
      return `Language server '${args.language_id}' is not configured.`;
    }
    if (!this.client.isServerRunning(args.language_id)) {
      return `Language server '${args.language_id}' is not running.`;
    }
    const project = this.client.getProjectId(args.language_id);
    const capabilities = this.client.getServerCapabilities(args.language_id);
    if (!capabilities) {
      return `Capabilities not available for '${args.language_id}' language server.`;
    }
    const tools = this.generateToolsMap(capabilities, this.getToolCapabilities());
    return { language_id: args.language_id, project, capabilities, tools };
  }

  /**
   * Lists all configured projects for a language server
   *
   * Retrieves project configurations including paths, extensions, and settings
   * for all projects associated with the specified language server.
   *
   * @private
   * @param {object} args - Language server identification
   * @returns {Promise<ProjectConfig[] | string>} Array of project configurations or error message
   */
  private async handleGetServerProjects(args: Input<'getServerProjects'>): Promise<unknown> {
    if (!this.config.hasServerConfig(args.language_id)) {
      return `Language server '${args.language_id}' is not configured.`;
    }
    if (!this.client.isServerRunning(args.language_id)) {
      return `Language server '${args.language_id}' is not running.`;
    }
    const serverConfig = this.config.getServerConfig(args.language_id);
    const projects = serverConfig.projects.map(project => ({
      name: project.name,
      path: project.path,
      extensions: serverConfig.extensions,
      configuration: serverConfig.configuration ?? {},
      description: project.description ?? '',
      url: project.url ?? ''
    }));
    if (this.database?.missing.length) {
      return { missing: `No checkout on this computer, so these cannot start here: ${this.database.missing.join(', ')}`, projects };
    }
    return projects;
  }

  /**
   * Gets runtime status of language servers
   *
   * Provides detailed status information including process state, uptime,
   * project associations, and error conditions for monitoring and debugging.
   *
   * @private
   * @param {object} args - Optional language server filter
   * @returns {Promise<ServerStatus | Record<string, ServerStatus>>} Server status or status map for all servers
   */
  private async handleGetServerStatus(args: Input<'getServerStatus'>): Promise<ServerStatus | Record<string, ServerStatus>> {
    if (!args.language_id) {
      const statusPromises = this.client.getServers().map(async (languageId) => {
        try {
          const connection = this.client.isServerRunning(languageId);
          const uptime = this.client.getServerUptime(languageId);
          if (!connection) {
            return [languageId, { languageId, status: 'stopped', uptime: `0ms` }];
          }
          const serverConnection = this.client.getServerConnection(languageId);
          if (!serverConnection || !serverConnection.initialized) {
            const pid = serverConnection?.process?.pid;
            const project = serverConnection?.name;
            return [languageId, { languageId, project, pid, status: 'starting', uptime: `${uptime}ms` }];
          }
          const pid = serverConnection.process.pid;
          const project = serverConnection.name;
          return [languageId, { languageId, project, pid, status: 'ready', uptime: `${uptime}ms` }];
        } catch (error) {
          return [languageId, { status: 'error', uptime: `0ms`, error: error instanceof Error ? error.message : String(error) }];
        }
      });
      const results = await Promise.allSettled(statusPromises);
      const statusEntries = results.map(result => {
        if (result.status === 'fulfilled') {
          return result.value;
        } else {
          return ['unknown', { status: 'error', uptime: `0ms`, error: result.reason }];
        }
      });
      return Object.fromEntries(statusEntries);
    }
    if (!this.config.hasServerConfig(args.language_id)) {
      return { languageId: args.language_id, status: 'unconfigured', uptime: `0ms` };
    }
    const connection = this.client.isServerRunning(args.language_id);
    if (!connection) {
      return { languageId: args.language_id, status: 'stopped', uptime: `0ms` };
    }
    const serverConnection = this.client.getServerConnection(args.language_id);
    const uptime = this.client.getServerUptime(args.language_id);
    if (!serverConnection || !serverConnection.initialized) {
      const pid = serverConnection?.process?.pid;
      const project = serverConnection?.name;
      return { languageId: args.language_id, project, pid, status: 'starting', uptime: `${uptime}ms` };
    }
    const pid = serverConnection.process.pid;
    const project = serverConnection.name;
    return { languageId: args.language_id, project, pid, status: 'ready', uptime: `${uptime}ms` };
  }

  /**
   * Shows function parameters and signature help at cursor position
   *
   * Provides function signature information, parameter details, and overload
   * information to assist with function calls and method invocations.
   *
   * @private
   * @param {object} args - Position and file context for signature help
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<SignatureHelp | string>} Signature help information or error message
   */
  private async handleGetSignature(args: Input<'getSignature'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: TextDocumentPositionParams = {
      position: target.position,
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    return await this.client.sendServerRequest(target.file, SignatureHelpRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Answers one card about a symbol
   *
   * @private
   * @param {object} args - Tool arguments
   * @param {ServerContext} ctx - Request context, its signal cancels the walk
   * @returns {Promise<string>} Answer lines
   */
  private async handleGetSymbol(args: Input<'getSymbol'>, ctx: ServerContext): Promise<unknown> {
    return await this.graph.symbol(args.language_id, args.symbol, args.file_path, ctx.mcpReq.signal, (target) => this.notes.line(target, ctx.mcpReq.signal));
  }

  /**
   * Navigates to where symbol is originally defined
   *
   * Locates the primary definition of symbols, functions, classes, or variables
   * for precise navigation to declaration sites.
   *
   * @private
   * @param {object} args - Position and file context for definition lookup
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<Location[] | string>} Array of definition locations or error message
   */
  private async handleGetSymbolDefinitions(args: Input<'getSymbolDefinitions'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: TextDocumentPositionParams = {
      position: target.position,
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    const result = await this.client.sendServerRequest(target.file, DefinitionRequest.method, params, ctx.mcpReq.signal);
    return this.answerLocations(target.file, target.position.line, result, 'definitions', 'No definition found.');
  }

  /**
   * Finds all locations where symbol is used or referenced
   *
   * Searches for all usages of a symbol throughout the workspace,
   * with optional inclusion of the symbol's declaration site.
   *
   * @private
   * @param {object} args - Position, file context, and declaration inclusion settings
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<Location[] | string>} Array of reference locations or error message
   */
  private async handleGetSymbolReferences(args: Input<'getSymbolReferences'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: ReferenceParams = {
      context: { includeDeclaration: args.include_declaration ?? true },
      position: target.position,
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    const result = await this.client.sendServerRequest(target.file, ReferencesRequest.method, params, ctx.mcpReq.signal);
    return this.answerLocations(target.file, target.position.line, result, 'references', 'No references found.');
  }

  /**
   * Lists all symbols in document with pagination
   *
   * Extracts document outline including functions, classes, variables,
   * and other symbols with hierarchical structure and pagination support.
   *
   * @private
   * @param {object} args - File path and pagination parameters
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<{data: {symbols: DocumentSymbol[]}, pagination: PageMetadata} | string>} Paginated symbol listing or error message
   */
  private async handleGetSymbols(args: Input<'getSymbols'>, ctx: ServerContext): Promise<unknown> {
    const timer = Date.now();
    const params = {
      textDocument: { uri: Uri.fromPath(args.file_path) }
    };
    const fullResult = await this.client.sendServerRequest(args.file_path, DocumentSymbolRequest.method, params, ctx.mcpReq.signal);
    if (typeof fullResult === 'string' || !Array.isArray(fullResult)) {
      return this.client.response(fullResult);
    }
    const description = `Showing document symbols for '${args.file_path}' file.`;
    const elapsed = Date.now() - timer;
    return this.paginatedResponse(fullResult, args, description, {
      file_path: args.file_path,
      time: `${elapsed}ms`
    });
  }

  /**
   * Lists the places in test files that reach a symbol
   *
   * @private
   * @param {object} args - Tool arguments
   * @param {ServerContext} ctx - Request context, its signal cancels the walk
   * @returns {Promise<string>} Answer lines
   */
  private async handleGetTests(args: Input<'getTests'>, ctx: ServerContext): Promise<unknown> {
    return await this.graph.tests(args.language_id, args.symbol, args.file_path, args.depth, ctx.mcpReq.signal, this.getProgress(ctx));
  }

  /**
   * Finds the shortest chain of calls from one symbol to another
   *
   * @private
   * @param {object} args - Tool arguments
   * @param {ServerContext} ctx - Request context, its signal cancels the walk
   * @returns {Promise<string>} Answer lines
   */
  private async handleGetTrace(args: Input<'getTrace'>, ctx: ServerContext): Promise<unknown> {
    return await this.graph.trace(args.language_id, args.from, args.to, args.file_path, args.depth, ctx.mcpReq.signal, this.getProgress(ctx));
  }

  /**
   * Navigates to where symbol type is defined
   *
   * Locates the definition of a symbol's type rather than the symbol itself,
   * useful for understanding data types and class definitions.
   *
   * @private
   * @param {object} args - Position and file context for type definition lookup
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<Location[] | string>} Array of type definition locations or error message
   */
  private async handleGetTypeDefinitions(args: Input<'getTypeDefinitions'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: TextDocumentPositionParams = {
      position: target.position,
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    const result = await this.client.sendServerRequest(target.file, TypeDefinitionRequest.method, params, ctx.mcpReq.signal);
    return this.answerLocations(target.file, target.position.line, result, 'type definitions', 'No type definition found.');
  }

  /**
   * Answers the type hierarchy of a symbol, walking supertypes and subtypes
   *
   * Prepares the type hierarchy, then walks each direction asked for up to
   * `depth` levels and writes each type as a readable line, indented by level.
   *
   * @private
   * @param {object} args - Symbol or position, direction and depth
   * @param {ServerContext} ctx - Request context, its signal cancels the language server requests
   * @returns {Promise<string>} Readable lines ending with a `Checked:` line, or an error message
   */
  private async handleGetTypeHierarchy(args: Input<'getTypeHierarchy'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: TypeHierarchyPrepareParams = {
      position: target.position,
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    const prepared = await this.client.sendServerRequest(target.file, TypeHierarchyPrepareRequest.method, params, ctx.mcpReq.signal);
    const error = Answer.getError(prepared);
    if (error !== undefined) {
      return error;
    }
    const items = (Array.isArray(prepared) ? prepared : []) as TypeHierarchyItem[];
    const project = this.client.getProjectRoot(target.file);
    const place = (item: TypeHierarchyItem): string => {
      const [found] = Answer.getPlaces({ range: item.selectionRange, uri: item.uri }, project?.path);
      return found ? `${item.name} (${found.path}:${found.line})` : item.name;
    };
    if (!items.length) {
      const file = project ? relative(project.path, resolve(target.file)) : target.file;
      return new Reply(`No type was found at ${file}:${target.position.line + 1}.\nChecked: type hierarchy of the symbol, 1 request`, prepared);
    }
    let asked = 1;
    const lines: string[] = [];
    const directions = args.direction === 'both' ? ['supertypes', 'subtypes'] as const : [args.direction];
    for (const item of items) {
      lines.push(`Type hierarchy of ${place(item)}:`);
      for (const direction of directions) {
        const method = direction === 'supertypes' ? TypeHierarchySupertypesRequest.method : TypeHierarchySubtypesRequest.method;
        const found: string[] = [];
        const seen = new Set<string>([`${item.uri}:${item.selectionRange.start.line}`]);
        let level = [item];
        for (let depth = 1; depth <= args.depth && level.length; depth++) {
          const next: TypeHierarchyItem[] = [];
          for (const parent of level) {
            asked++;
            const answer = await this.client.sendServerRequest(Uri.toPath(parent.uri), method, { item: parent }, ctx.mcpReq.signal, false);
            for (const child of (Array.isArray(answer) ? answer : []) as TypeHierarchyItem[]) {
              const key = `${child.uri}:${child.selectionRange.start.line}`;
              if (!seen.has(key)) {
                seen.add(key);
                next.push(child);
                found.push(`${'  '.repeat(depth)}${place(child)}`);
              }
            }
          }
          level = next;
        }
        lines.push(found.length ? `${direction === 'supertypes' ? 'Supertypes' : 'Subtypes'}, ${found.length}:` : `No ${direction} within ${args.depth} ${args.depth === 1 ? 'level' : 'levels'}.`, ...found);
      }
    }
    lines.push(`Checked: ${directions.join(' and ')} up to ${args.depth} ${args.depth === 1 ? 'level' : 'levels'}, ${asked} ${asked === 1 ? 'request' : 'requests'}`);
    return new Reply(lines.join('\n'), prepared);
  }
  /**
   * Formats entire document according to language server style rules
   *
   * Applies consistent formatting using configured style guidelines including
   * indentation, spacing, and language-specific formatting conventions.
   *
   * @private
   * @param {object} args - File path for document formatting
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<TextEdit[] | string>} Array of text edits for formatting or error message
   */
  private async handlePreviewFormat(args: Input<'previewFormat'>, ctx: ServerContext): Promise<unknown> {
    const params = {
      options: this.getFormattingOptions(args.file_path),
      textDocument: { uri: Uri.fromPath(args.file_path) }
    };
    return await this.client.sendServerRequest(args.file_path, DocumentFormattingRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Formats specific code range according to language server style rules
   *
   * Applies formatting to a selected text range while preserving
   * surrounding code structure and maintaining consistent style.
   *
   * @private
   * @param {object} args - Range and file context for targeted formatting
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<TextEdit[] | string>} Array of text edits for range formatting or error message
   */
  private async handlePreviewRangeFormat(args: Input<'previewRangeFormat'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params = {
      options: this.getFormattingOptions(target.file),
      range: target.range,
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    return await this.client.sendServerRequest(target.file, DocumentRangeFormattingRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Previews all locations that would be renamed with symbol
   *
   * Generates a preview of all code locations that would be affected
   * by a symbol rename operation for review before execution.
   *
   * @private
   * @param {object} args - Position, file context, and new symbol name
   * @param {ServerContext} ctx - Request context, its signal cancels the language server request
   * @returns {Promise<WorkspaceEdit | string>} Workspace edit with rename changes or error message
   */
  private async handlePreviewRename(args: Input<'previewRename'>, ctx: ServerContext): Promise<unknown> {
    const target = await this.getTarget(args, ctx.mcpReq.signal);
    if (typeof target === 'string') {
      return target;
    }
    const params: RenameParams = {
      newName: args.new_name,
      position: target.position,
      textDocument: { uri: Uri.fromPath(target.file) }
    };
    return await this.client.sendServerRequest(target.file, RenameRequest.method, params, ctx.mcpReq.signal);
  }

  /**
   * Restarts language server with specified project
   *
   * Stops current server instance and starts fresh with new or same project,
   * useful for configuration changes or error recovery.
   *
   * @private
   * @param {object} args - Language server and project identification
   * @returns {Promise<Response | string>} Restart result with timing information or error message
   */
  private async handleRestartServer(args: Input<'restartServer'>): Promise<unknown> {
    return await this.client.restartServer(args.language_id, args.project);
  }

  /**
   * Saves a note on a symbol, a file or the project
   *
   * @private
   * @param {object} args - Tool arguments
   * @param {ServerContext} ctx - Request context, its signal cancels the language server requests
   * @returns {Promise<string>} Answer lines
   */
  private async handleSaveNote(args: Input<'saveNote'>, ctx: ServerContext): Promise<unknown> {
    return await this.notes.save({ body: args.body, filePath: args.file_path, kind: args.kind, languageId: args.language_id, link: args.link, replaces: args.replaces, symbol: args.symbol }, ctx.mcpReq.signal);
  }

  /**
   * Starts a language server for specified language and project
   *
   * Initializes new language server instance with project configuration,
   * enabling LSP features for the target codebase.
   *
   * @private
   * @param {object} args - Language server and optional project identification
   * @returns {Promise<Response | string>} Startup result with server information or error message
   */
  private async handleStartServer(args: Input<'startServer'>): Promise<unknown> {
    return await this.client.startServer(args.language_id, args.project);
  }

  /**
   * Stops a running language server gracefully
   *
   * Terminates language server process and cleans up resources,
   * ensuring proper shutdown sequence and resource cleanup.
   *
   * @private
   * @param {object} args - Language server identification
   * @returns {Promise<string>} Success message or error message
   */
  private async handleStopServer(args: Input<'stopServer'>): Promise<unknown> {
    if (!this.client.isServerRunning(args.language_id)) {
      return `Language server '${args.language_id}' is not running.`;
    }
    const connection = this.client.getServerConnection(args.language_id);
    if (connection) {
      await this.client.stopServer(connection.name);
    }
    return `Successfully stopped '${args.language_id}' language server.`;
  }

  /**
   * Brings the database up to date and reads the languages and projects again
   *
   * @private
   * @param {object} _args - No arguments
   * @param {ServerContext} ctx - Request context, its signal stops between migration files
   * @returns {Promise<string>} What was applied and imported, as lines
   */
  private async handleUpdate(_args: Input<'update'>, ctx: ServerContext): Promise<unknown> {
    if (!this.database) {
      return 'No settings file was found, so there is no database to update. Create ~/.claude/lsp/config.json with `database` and `computer`, or point LSP_CONFIG_PATH at one.';
    }
    const result = await this.database.store.update(this.database.file, ctx.mcpReq.signal);
    const loaded = await this.database.store.loadServers();
    this.config.replace(Config.fromData(loaded.servers));
    this.database.missing = loaded.missing;
    const lines = [`Schema is at version ${result.currentVersion} of ${result.latestVersion}.`];
    lines.push(result.applied.length ? `Applied: ${result.applied.map((file) => file.version ? `${String(file.version).padStart(4, '0')} ${file.name}` : `repeatable ${file.name}`).join(', ')}.` : 'Nothing to apply.');
    for (const row of result.imported) {
      lines.push(`Import ${row.kind} ${row.name}: ${row.state}`);
    }
    const servers = this.config.getServers();
    lines.push(`Read ${servers.length} languages from the database: ${servers.join(', ') || 'none'}.`);
    if (loaded.missing.length) {
      lines.push(`No checkout on this computer for: ${loaded.missing.join(', ')}. An admin can add one with set_checkout.`);
    }
    return lines.join('\n');
  }
  /**
   * Withdraws a note
   *
   * @private
   * @param {object} args - Tool arguments
   * @returns {Promise<string>} Answer line
   */
  private async handleWithdrawNote(args: Input<'withdrawNote'>): Promise<unknown> {
    return await this.notes.withdraw(args.language_id, args.id);
  }

  /**
   * Creates a paginated MCP response with standardized pagination metadata
   *
   * @private
   * @template T - Type of items being paginated
   * @param {T[]} items - Array of items to paginate
   * @param {object} args - Pagination arguments with limit and offset
   * @param {string} description - Descriptive message for the response
   * @param {Record<string, unknown>} [data] - Optional additional data to include in response
   * @returns {Response} MCP-compliant paginated response with data and pagination metadata
   */
  private paginatedResponse<T>(items: T[], args: { limit?: number; offset?: number }, description: string, data?: Record<string, unknown>): Response {
    const limit = args.limit ?? this.limit;
    const offset = args.offset ?? 0;
    const total = items.length;
    const paginatedItems = items.slice(offset, offset + limit);
    const more = offset + limit < total;
    const response = { ...data, items: paginatedItems };
    const pagination = { more, offset, total };
    return this.client.response(description, false, { response, pagination });
  }

  /**
   * Registers every tool on a server, one `registerTool` for each
   *
   * @private
   * @param {McpServer} server - Server to register the tools on
   */
  private registerAll(server: McpServer): void {
    server.registerTool('find_symbol', this.tool.findSymbol(), this.guard('find_symbol', this.handleFindSymbol.bind(this)));
    server.registerTool('get_changes', this.tool.getChanges(), this.guard('get_changes', this.handleGetChanges.bind(this)));
    server.registerTool('get_code_actions', this.tool.getCodeActions(), this.guard('get_code_actions', this.handleGetCodeActions.bind(this)));
    server.registerTool('get_completions', this.tool.getCompletions(), this.guard('get_completions', this.handleGetCompletions.bind(this)));
    server.registerTool('get_diagnostics', this.tool.getDiagnostics(), this.guard('get_diagnostics', this.handleGetDiagnostics.bind(this)));
    server.registerTool('get_editor_feature', this.tool.getEditorFeature(), this.guard('get_editor_feature', this.handleGetEditorFeature.bind(this)));
    server.registerTool('get_hotspots', this.tool.getHotspots(), this.guard('get_hotspots', this.handleGetHotspots.bind(this)));
    server.registerTool('get_hover', this.tool.getHover(), this.guard('get_hover', this.handleGetHover.bind(this)));
    server.registerTool('get_impact', this.tool.getImpact(), this.guard('get_impact', this.handleGetImpact.bind(this)));
    server.registerTool('get_implementations', this.tool.getImplementations(), this.guard('get_implementations', this.handleGetImplementations.bind(this)));
    server.registerTool('get_inlay_hints', this.tool.getInlayHints(), this.guard('get_inlay_hints', this.handleGetInlayHints.bind(this)));
    server.registerTool('get_links', this.tool.getLinks(), this.guard('get_links', this.handleGetLinks.bind(this)));
    server.registerTool('get_notes', this.tool.getNotes(), this.guard('get_notes', this.handleGetNotes.bind(this)));
    server.registerTool('get_overview', this.tool.getOverview(), this.guard('get_overview', this.handleGetOverview.bind(this)));
    server.registerTool('get_project_files', this.tool.getProjectFiles(), this.guard('get_project_files', this.handleGetProjectFiles.bind(this)));
    server.registerTool('get_project_symbols', this.tool.getProjectSymbols(), this.guard('get_project_symbols', this.handleGetProjectSymbols.bind(this)));
    server.registerTool('get_server_capabilities', this.tool.getServerCapabilities(), this.guard('get_server_capabilities', this.handleGetServerCapabilities.bind(this)));
    server.registerTool('get_server_projects', this.tool.getServerProjects(), this.guard('get_server_projects', this.handleGetServerProjects.bind(this)));
    server.registerTool('get_server_status', this.tool.getServerStatus(), this.guard('get_server_status', this.handleGetServerStatus.bind(this)));
    server.registerTool('get_signature', this.tool.getSignature(), this.guard('get_signature', this.handleGetSignature.bind(this)));
    server.registerTool('get_symbol', this.tool.getSymbol(), this.guard('get_symbol', this.handleGetSymbol.bind(this)));
    server.registerTool('get_symbol_definitions', this.tool.getSymbolDefinitions(), this.guard('get_symbol_definitions', this.handleGetSymbolDefinitions.bind(this)));
    server.registerTool('get_symbol_references', this.tool.getSymbolReferences(), this.guard('get_symbol_references', this.handleGetSymbolReferences.bind(this)));
    server.registerTool('get_symbols', this.tool.getSymbols(), this.guard('get_symbols', this.handleGetSymbols.bind(this)));
    server.registerTool('get_tests', this.tool.getTests(), this.guard('get_tests', this.handleGetTests.bind(this)));
    server.registerTool('get_trace', this.tool.getTrace(), this.guard('get_trace', this.handleGetTrace.bind(this)));
    server.registerTool('get_type_definitions', this.tool.getTypeDefinitions(), this.guard('get_type_definitions', this.handleGetTypeDefinitions.bind(this)));
    server.registerTool('get_type_hierarchy', this.tool.getTypeHierarchy(), this.guard('get_type_hierarchy', this.handleGetTypeHierarchy.bind(this)));
    server.registerTool('preview_format', this.tool.previewFormat(), this.guard('preview_format', this.handlePreviewFormat.bind(this)));
    server.registerTool('preview_range_format', this.tool.previewRangeFormat(), this.guard('preview_range_format', this.handlePreviewRangeFormat.bind(this)));
    server.registerTool('preview_rename', this.tool.previewRename(), this.guard('preview_rename', this.handlePreviewRename.bind(this)));
    server.registerTool('restart_server', this.tool.restartServer(), this.guard('restart_server', this.handleRestartServer.bind(this)));
    server.registerTool('save_note', this.tool.saveNote(), this.guard('save_note', this.handleSaveNote.bind(this)));
    server.registerTool('start_server', this.tool.startServer(), this.guard('start_server', this.handleStartServer.bind(this)));
    server.registerTool('stop_server', this.tool.stopServer(), this.guard('stop_server', this.handleStopServer.bind(this)));
    server.registerTool('update', this.tool.update(), this.guard('update', this.handleUpdate.bind(this)));
    server.registerTool('withdraw_note', this.tool.withdrawNote(), this.guard('withdraw_note', this.handleWithdrawNote.bind(this)));
  }

  /**
   * Extracts file path from URI and validates presence
   *
   * Converts the item's `file:` URI back into a local file path, decoding it.
   * Returns error message if URI is missing or malformed.
   *
   * @private
   * @param {{name: string, uri?: string}} item - Object with name and optional URI property
   * @returns {string} Decoded file path or error message
   */
  private setFilePath(item: { name: string, uri?: string }): string {
    if (!item.uri) {
      return `Invalid '${item.name}' item: missing URI`;
    }
    return Uri.toPath(item.uri);
  }

  /**
   * Builds a fresh McpServer with every tool registered
   *
   * The language server processes live in the shared `Client`, so a second
   * server the factory builds for the same connection starts nothing new.
   * The SDK's own diagnostics go to the logger, and the server is handed to
   * the logger so language server logs reach the client that it serves.
   *
   * @returns {McpServer} Server ready to serve one connection
   */
  createServer(): McpServer {
    const server = new McpServer({ name: 'mcp-lsp', version: Client.version() }, { capabilities: { logging: {}, tools: {} }, logger: this.logger });
    this.registerAll(server);
    this.skills?.attach(server);
    this.logger.addServer(server);
    return server;
  }

  /**
   * Loads the skills the server serves, once, before the first connection
   *
   * The skills are the rows of the `skill` table of the shared database. A
   * failure, or no database, leaves the server without skills and with all
   * its tools.
   *
   * @returns {Promise<void>}
   */
  async loadSkills(): Promise<void> {
    if (!this.database) {
      return;
    }
    try {
      const files = Skill.getFiles(await this.database.store.loadSkills());
      if (Object.keys(files).length > 0) {
        this.skills = await SkillsExtension.load(memorySkillFiles(files), { onWarning: (warning) => this.logger.warn(`Skill ${warning.path}: ${warning.message}`) });
      }
    } catch (error) {
      this.logger.warn(`Skills not loaded: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
