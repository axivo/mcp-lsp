/**
 * Graph Tools Built From Language Server Answers
 *
 * @module server/graph
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  CallHierarchyIncomingCallsRequest,
  CallHierarchyOutgoingCallsRequest,
  CallHierarchyPrepareRequest,
  DocumentSymbolRequest,
  HoverRequest,
  ReferencesRequest,
  WorkspaceSymbolRequest,
  type CallHierarchyIncomingCall,
  type CallHierarchyItem,
  type CallHierarchyOutgoingCall,
  type Location,
  type Range
} from 'vscode-languageserver-protocol';
import { Answer } from './answer.js';
import { Client } from './client.js';
import type { ProjectConfig } from './config.js';
import type { Store } from './store.js';
import { Symbols, type Target } from './symbol.js';
import { Uri } from './uri.js';

/**
 * A caller found by walking incoming calls
 *
 * @property {CallHierarchyItem} item - The calling symbol
 * @property {number} level - How many calls away from the symbol walked
 * @property {Range} range - Where the call is, in the caller's file
 * @property {string} via - Name of the symbol it calls
 */
type Caller = {
  item: CallHierarchyItem;
  level: number;
  range: Range;
  via: string;
};

/**
 * A symbol of a document, with its full range
 *
 * @property {LspSymbol[]} [children] - Symbols inside it
 * @property {string} [containerName] - Enclosing symbol, in a flat answer
 * @property {number} [kind] - LSP symbol kind
 * @property {{ range: Range; uri: string }} [location] - Where it is, in a flat answer
 * @property {string} name - Symbol name
 * @property {Range} range - Range of the whole symbol
 * @property {Range} [selectionRange] - Range of its name
 */
type LspSymbol = {
  children?: LspSymbol[];
  containerName?: string;
  kind?: number;
  location?: { range: Range; uri: string };
  name: string;
  range?: Range;
  selectionRange?: Range;
};

/**
 * Reports one step of a long walk
 *
 * @param {number} done - Steps done
 * @param {number | undefined} total - Steps in all, when known
 * @param {string} message - What the step was
 */
export type Progress = (done: number, total: number | undefined, message: string) => void;

/**
 * What one tool call walked, for its `Checked` line
 *
 * @property {number} asked - Requests sent to the language server
 * @property {number} cached - Answers read from the cache
 * @property {boolean} clean - The checkout has no uncommitted change, so answers can be kept
 * @property {string} [commit] - Commit checked out, when the project is a git repository
 * @property {string} languageId - Language identifier
 * @property {Progress} [progress] - Reports each step, when the client asked for progress
 * @property {ProjectConfig} project - Project of the running language server
 * @property {string} root - URI of the project folder
 * @property {AbortSignal} [signal] - Signal of the tool call
 * @property {Map<string, string[]>} texts - Lines of the files read in this call
 */
type Walk = {
  asked: number;
  cached: number;
  clean: boolean;
  commit?: string;
  languageId: string;
  progress?: Progress;
  project: ProjectConfig;
  root: string;
  signal?: AbortSignal;
  texts: Map<string, string[]>;
};

/**
 * Graph tools: find, describe, walk and summarize code through the language server
 *
 * Each tool answers in one call from what the language server found, and ends
 * with a `Checked` line that says what was walked, on which commit, and how
 * many answers came from the cache. A link the language server cannot vouch
 * for, like a reference that is not a call, is labelled weak. Nothing is
 * scored: answers count what was found and list it.
 *
 * Answers are kept per project and commit while the checkout is clean, in
 * memory and, with a database, in `answer_cache`, so siblings on the same
 * commit share them. A checkout with uncommitted changes is never cached.
 *
 * @class Graph
 */
export class Graph {
  private answers: Map<string, Map<string, string>> = new Map();
  private client: Client;
  private readonly execFileAsync = promisify(execFile);
  private store: Store | undefined;
  private symbols: Symbols;
  private static readonly kinds: Record<number, string> = { 1: 'file', 2: 'module', 3: 'namespace', 4: 'package', 5: 'class', 6: 'method', 7: 'property', 8: 'field', 9: 'constructor', 10: 'enum', 11: 'interface', 12: 'function', 13: 'variable', 14: 'constant', 22: 'enum member', 23: 'struct', 26: 'type parameter' };
  private static readonly declarations = [5, 6, 9, 10, 11, 12, 23];
  private static readonly maxDepth = 5;
  private static readonly testFile = /(^|[\\/])(__tests__|spec|tests?)[\\/]|[._-](test|spec)\.[^.\\/]+$|(^|[\\/])test_[^\\/]+\.py$/;

  /**
   * Creates the graph tools around the client
   *
   * @param {Client} client - Language server client
   * @param {Symbols} symbols - Symbol lookup by name
   * @param {Store} [store] - Database that shares the answer cache, when there is one
   */
  constructor(client: Client, symbols: Symbols, store?: Store) {
    this.client = client;
    this.store = store;
    this.symbols = symbols;
  }

  /**
   * Asks the language server, reading the cache first on a clean checkout
   *
   * @private
   * @param {Walk} walk - The tool call's walk
   * @param {string} file - File that routes the request to the server
   * @param {string} method - LSP method
   * @param {unknown} params - LSP parameters
   * @returns {Promise<unknown>} Answer, or the words of a failed request
   */
  private async ask(walk: Walk, file: string, method: string, params: unknown): Promise<unknown> {
    const root = `${walk.root}/`;
    const request = `${method} ${this.canonical(params)}`.replaceAll(root, '$ROOT/');
    const kept = walk.clean && walk.commit ? await this.getKept(walk.project.name, walk.commit) : undefined;
    const hit = kept?.get(request);
    if (hit !== undefined) {
      walk.cached += 1;
      return JSON.parse(hit.replaceAll('$ROOT/', root));
    }
    const answer = await this.client.sendServerRequest(file, method, params, walk.signal, walk.asked + walk.cached === 0);
    walk.asked += 1;
    if (kept && walk.commit && Answer.getError(answer) === undefined) {
      const text = JSON.stringify(answer ?? null).replaceAll(root, '$ROOT/');
      kept.set(request, text);
      await this.store?.saveAnswer(walk.project.name, walk.commit, request, text).catch(() => undefined);
    }
    return answer;
  }

  /**
   * Starts a walk on the project a language server is running
   *
   * @private
   * @param {string} languageId - Language identifier
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @param {Progress} [progress] - Reports each step
   * @returns {Promise<Walk | string>} The walk, or words when the server is not running
   */
  private async begin(languageId: string, signal?: AbortSignal, progress?: Progress): Promise<Walk | string> {
    const project = this.client.getProject(languageId);
    if (!project) {
      return `Language server '${languageId}' is not running.`;
    }
    const head = await this.runGit(project.path, ['rev-parse', 'HEAD']);
    const status = head ? await this.runGit(project.path, ['status', '--porcelain', '--untracked-files=no']) : undefined;
    return {
      asked: 0,
      cached: 0,
      clean: status === '',
      ...(head ? { commit: head.trim() } : {}),
      languageId,
      ...(progress ? { progress } : {}),
      project,
      root: Uri.fromPath(project.path),
      ...(signal ? { signal } : {}),
      texts: new Map()
    };
  }

  /**
   * Writes a value as JSON with its keys sorted, so the same request always has the same key
   *
   * An item read back from the database comes with its keys in another
   * order, and is sent again as part of the next request.
   *
   * @private
   * @param {unknown} value - Value to write
   * @returns {string} JSON text with sorted keys
   */
  private canonical(value: unknown): string {
    return JSON.stringify(value, (_, inner: unknown) => inner && typeof inner === 'object' && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner).sort(([left], [right]) => left < right ? -1 : 1)) : inner);
  }

  /**
   * Writes the end of a `Checked` line: commit and cache use
   *
   * @private
   * @param {Walk} walk - The tool call's walk
   * @returns {string} Commit and cache words
   */
  private checked(walk: Walk): string {
    const commit = walk.commit ? `commit ${walk.commit.slice(0, 7)}${walk.clean ? '' : ' with uncommitted changes, not cached'}` : 'not a git checkout, not cached';
    const total = walk.asked + walk.cached;
    return `${commit}, ${walk.cached} of ${total} answers from the cache`;
  }

  /**
   * Flattens document symbols into names with ranges, members as Container.name
   *
   * @private
   * @param {LspSymbol[]} symbols - Document symbols
   * @param {string} [container] - Name of the enclosing symbol
   * @returns {{ kind: number; name: string; range: Range; selection: Range }[]} Every symbol, outer first
   */
  private flatten(symbols: LspSymbol[], container?: string): { kind: number; name: string; range: Range; selection: Range }[] {
    const flat: { kind: number; name: string; range: Range; selection: Range }[] = [];
    for (const symbol of symbols) {
      const range = symbol.range ?? symbol.location?.range;
      if (range) {
        const parent = symbol.containerName ?? container;
        flat.push({ kind: symbol.kind ?? 0, name: parent ? `${parent}.${symbol.name}` : symbol.name, range, selection: symbol.selectionRange ?? range });
      }
      flat.push(...this.flatten(symbol.children ?? [], symbol.name));
    }
    return flat;
  }

  /**
   * Gets the answers kept for a project at a commit, loading them from the database once
   *
   * @private
   * @param {string} project - Project name
   * @param {string} commit - Commit
   * @returns {Promise<Map<string, string>>} Answers by request
   */
  private async getKept(project: string, commit: string): Promise<Map<string, string>> {
    const key = `${project}@${commit}`;
    let kept = this.answers.get(key);
    if (!kept) {
      kept = new Map();
      try {
        kept = this.store ? await this.store.loadAnswers(project, commit) : kept;
      } catch {
        kept = new Map();
      }
      this.answers.set(key, kept);
    }
    return kept;
  }

  /**
   * Keeps the top-level symbols of a document symbol answer, hierarchical or flat
   *
   * @private
   * @param {unknown} answer - Document symbol answer
   * @returns {LspSymbol[]} Symbols with no container, callbacks left out
   */
  private getTopLevel(answer: unknown): LspSymbol[] {
    return ((Array.isArray(answer) ? answer : []) as LspSymbol[]).filter((symbol) => !symbol.containerName && !symbol.name.endsWith(' callback'));
  }

  /**
   * Checks whether a path is a test file, by its folder or its name
   *
   * @private
   * @param {string} path - Path relative to the project
   * @returns {boolean} True for a test file
   */
  private isTest(path: string): boolean {
    return Graph.testFile.test(path);
  }

  /**
   * Counts the letters to change to turn one name into another
   *
   * @private
   * @param {string} left - First name
   * @param {string} right - Second name
   * @returns {number} Edit distance, case ignored
   */
  private levenshtein(left: string, right: string): number {
    const a = left.toLowerCase();
    const b = right.toLowerCase();
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
      const current = [i];
      for (let j = 1; j <= b.length; j++) {
        current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      previous = current;
    }
    return previous[b.length] ?? 0;
  }

  /**
   * Writes a place as `path:line: code`, the path relative to the project and the line from 1
   *
   * @private
   * @param {Walk} walk - The tool call's walk
   * @param {string} uri - File URI
   * @param {number} line - Zero-based line
   * @returns {string} The place
   */
  private place(walk: Walk, uri: string, line: number): string {
    return `${this.relativePath(walk, uri)}:${line + 1}: ${this.read(walk, uri)[line]?.trim() ?? ''}`;
  }

  /**
   * Prepares the call hierarchy items of a symbol
   *
   * @private
   * @param {Walk} walk - The tool call's walk
   * @param {Target} target - The symbol
   * @returns {Promise<CallHierarchyItem[] | string>} Items, or words when the server has no call hierarchy
   */
  private async prepare(walk: Walk, target: Target): Promise<CallHierarchyItem[] | string> {
    const answer = await this.ask(walk, target.file, CallHierarchyPrepareRequest.method, { position: target.position, textDocument: { uri: Uri.fromPath(target.file) } });
    return Answer.getError(answer) ?? (Array.isArray(answer) ? answer as CallHierarchyItem[] : []);
  }

  /**
   * Reads the lines of a file once per tool call
   *
   * @private
   * @param {Walk} walk - The tool call's walk
   * @param {string} uri - File URI
   * @returns {string[]} Lines, empty when the file cannot be read
   */
  private read(walk: Walk, uri: string): string[] {
    let lines = walk.texts.get(uri);
    if (!lines) {
      try {
        lines = readFileSync(Uri.toPath(uri), 'utf8').split(/\r?\n/);
      } catch {
        lines = [];
      }
      walk.texts.set(uri, lines);
    }
    return lines;
  }

  /**
   * Reads which project files each file imports, from relative import lines
   *
   * @private
   * @param {Walk} walk - The tool call's walk
   * @param {string[]} files - Absolute paths of the project files
   * @returns {Map<string, string[]>} Imported project files by file, relative to the project
   */
  private readImports(walk: Walk, files: string[]): Map<string, string[]> {
    const known = new Map<string, string>();
    for (const file of files) {
      const path = relative(walk.project.path, file);
      known.set(path, path);
      known.set(path.replace(/\.[^./]+$/, ''), path);
    }
    const imports = new Map<string, string[]>();
    for (const file of files) {
      const path = relative(walk.project.path, file);
      const targets = new Set<string>();
      for (const line of this.read(walk, Uri.fromPath(file))) {
        const match = /(?:from\s+|import\s+|require\()\s*['"](\.{1,2}\/[^'"]+)['"]/.exec(line);
        if (match?.[1]) {
          const joined = relative(walk.project.path, resolve(file, '..', match[1]));
          const found = known.get(joined) ?? known.get(joined.replace(/\.[^./]+$/, ''));
          if (found && found !== path) {
            targets.add(found);
          }
        }
      }
      imports.set(path, [...targets].sort());
    }
    return imports;
  }

  /**
   * Gets a file path relative to the project
   *
   * @private
   * @param {Walk} walk - The tool call's walk
   * @param {string} uri - File URI
   * @returns {string} Relative path
   */
  private relativePath(walk: Walk, uri: string): string {
    return relative(walk.project.path, Uri.toPath(uri));
  }

  /**
   * Resolves the symbol a graph tool is about
   *
   * @private
   * @param {string} languageId - Language identifier
   * @param {string} name - Symbol name
   * @param {string} [filePath] - File that narrows the lookup
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @returns {Promise<Target | string>} The symbol, or words
   */
  private async resolveTarget(languageId: string, name: string, filePath?: string, signal?: AbortSignal): Promise<Target | string> {
    return filePath ? await this.symbols.resolve(resolve(filePath), name, signal) : await this.symbols.resolveName(languageId, name, signal);
  }

  /**
   * Runs git in the project folder
   *
   * @private
   * @param {string} cwd - Project folder
   * @param {string[]} args - git arguments
   * @returns {Promise<string | undefined>} Output, or undefined when git fails
   */
  private async runGit(cwd: string, args: string[]): Promise<string | undefined> {
    try {
      const { stdout } = await this.execFileAsync('git', args, { cwd, maxBuffer: 32 * 1024 * 1024, timeout: 30000 });
      return stdout;
    } catch {
      return undefined;
    }
  }

  /**
   * Finds the position of a symbol's name, for symbols whose selection is the whole declaration
   *
   * @private
   * @param {Walk} walk - The tool call's walk
   * @param {string} uri - File URI
   * @param {string} name - Symbol name
   * @param {Range} selection - Selection range of the symbol
   * @returns {{ character: number; line: number }} Position on the name
   */
  private symbolPosition(walk: Walk, uri: string, name: string, selection: Range): { character: number; line: number } {
    const text = this.read(walk, uri)[selection.start.line] ?? '';
    const index = text.indexOf(name, selection.start.character);
    return { character: index === -1 ? selection.start.character : index, line: selection.start.line };
  }

  /**
   * Walks incoming calls to a depth, and finds references that are not calls
   *
   * @private
   * @param {Walk} walk - The tool call's walk
   * @param {Target} target - The symbol
   * @param {number} depth - Levels of callers to walk
   * @returns {Promise<{ callers: Caller[]; hierarchy: boolean; references: Location[]; weak: Location[] } | string>} What was found, or words when a request failed
   */
  private async walkCallers(walk: Walk, target: Target, depth: number): Promise<{ callers: Caller[]; hierarchy: boolean; references: Location[]; weak: Location[] } | string> {
    const referenced = await this.ask(walk, target.file, ReferencesRequest.method, { context: { includeDeclaration: false }, position: target.position, textDocument: { uri: Uri.fromPath(target.file) } });
    const referenceError = Answer.getError(referenced);
    if (referenceError) {
      return referenceError;
    }
    const references = (Array.isArray(referenced) ? referenced : []) as Location[];
    const prepared = await this.prepare(walk, target);
    const hierarchy = typeof prepared !== 'string' && prepared.length > 0;
    const callers: Caller[] = [];
    let frontier = typeof prepared === 'string' ? [] : prepared;
    const seen = new Set(frontier.map((item) => `${item.uri}:${item.selectionRange.start.line}`));
    for (let level = 1; level <= depth && frontier.length; level++) {
      const next: CallHierarchyItem[] = [];
      for (const [index, item] of frontier.entries()) {
        walk.progress?.(index + 1, frontier.length, `level ${level}: callers of ${item.name}`);
        const answer = await this.ask(walk, Uri.toPath(item.uri), CallHierarchyIncomingCallsRequest.method, { item });
        for (const call of (Array.isArray(answer) ? answer : []) as CallHierarchyIncomingCall[]) {
          const key = `${call.from.uri}:${call.from.selectionRange.start.line}`;
          for (const range of call.fromRanges.length ? call.fromRanges : [call.from.selectionRange]) {
            callers.push({ item: call.from, level, range, via: item.name });
          }
          if (!seen.has(key)) {
            seen.add(key);
            next.push(call.from);
          }
        }
      }
      frontier = next;
    }
    const skip = new Set(callers.filter((caller) => caller.level === 1).map((caller) => `${caller.item.uri}:${caller.range.start.line}`));
    skip.add(`${Uri.fromPath(target.file)}:${target.position.line}`);
    const weak = references.filter((reference) => {
      const key = `${reference.uri}:${reference.range.start.line}`;
      const keep = !skip.has(key);
      skip.add(key);
      return keep;
    });
    return { callers, hierarchy, references, weak };
  }

  /**
   * Answers what a branch changes, and what reaches the changed symbols
   *
   * Compares the checkout, uncommitted changes included, with the merge base
   * of `base`, finds the innermost symbols on changed lines, and counts the
   * callers of each one level up.
   *
   * @param {string} languageId - Language identifier
   * @param {string} base - Branch or commit to compare with
   * @param {number} limit - Most symbols to walk
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @param {Progress} [progress] - Reports each step
   * @returns {Promise<string>} Answer lines
   */
  async changes(languageId: string, base: string, limit: number, signal?: AbortSignal, progress?: Progress): Promise<string> {
    const walk = await this.begin(languageId, signal, progress);
    if (typeof walk === 'string') {
      return walk;
    }
    const mergeBase = (await this.runGit(walk.project.path, ['merge-base', base, 'HEAD']))?.trim();
    if (!mergeBase) {
      return `No merge base between '${base}' and HEAD was found in ${walk.project.path}, pass another \`base\`.`;
    }
    const diff = await this.runGit(walk.project.path, ['diff', '--relative', '--unified=0', '--no-color', '--no-ext-diff', mergeBase, '--', '.']) ?? '';
    const untracked = (await this.runGit(walk.project.path, ['ls-files', '--others', '--exclude-standard']) ?? '').split('\n').filter(Boolean);
    const changed = new Map<string, number[]>();
    let file: string | undefined;
    for (const line of diff.split('\n')) {
      if (line.startsWith('+++ ')) {
        file = line === '+++ /dev/null' ? undefined : line.replace(/^\+\+\+ b\//, '');
        if (file) {
          changed.set(file, []);
        }
      } else if (line.startsWith('--- a/') && diff.includes(`${line}\n+++ /dev/null`)) {
        changed.set(`${line.slice(6)} (deleted)`, []);
      } else if (file && line.startsWith('@@')) {
        const hunk = /\+(\d+)(?:,(\d+))?/.exec(line);
        const start = Number(hunk?.[1] ?? 0);
        const count = Number(hunk?.[2] ?? 1);
        for (let index = 0; index < Math.max(count, 1); index++) {
          changed.get(file)?.push(Math.max(start + index - 1, 0));
        }
      }
    }
    for (const path of untracked) {
      changed.set(path, this.read(walk, Uri.fromPath(resolve(walk.project.path, path))).map((_, index) => index));
    }
    if (!changed.size) {
      return `Nothing changed against '${base}' (merge base ${mergeBase.slice(0, 7)}).\nChecked: git diff against the merge base, uncommitted changes and new files included, ${this.checked(walk)}`;
    }
    const extensions = this.client.getServerExtensions(languageId);
    const lines: string[] = [];
    const found: { file: string; name: string; target: Target }[] = [];
    for (const [path, changedLines] of changed) {
      if (path.endsWith(' (deleted)') || !extensions.some((extension) => path.endsWith(extension))) {
        lines.push(`${path}: ${path.endsWith(' (deleted)') ? 'deleted' : `not a ${languageId} file`}`);
        continue;
      }
      const absolute = resolve(walk.project.path, path);
      const answer = await this.ask(walk, absolute, DocumentSymbolRequest.method, { textDocument: { uri: Uri.fromPath(absolute) } });
      const symbols = this.flatten((Array.isArray(answer) ? answer : []) as LspSymbol[]).filter((symbol) => Graph.declarations.includes(symbol.kind) && !symbol.name.endsWith(' callback'));
      const names = new Set<string>();
      for (const line of changedLines) {
        const inner = symbols.filter((symbol) => symbol.range.start.line <= line && line <= symbol.range.end.line).at(-1);
        if (inner && !names.has(inner.name)) {
          names.add(inner.name);
          found.push({ file: path, name: inner.name, target: { file: absolute, name: inner.name, position: this.symbolPosition(walk, Uri.fromPath(absolute), inner.name.split('.').at(-1) ?? inner.name, inner.selection), range: inner.range } });
        }
      }
      if (!names.size) {
        lines.push(`${path}: changed outside any symbol`);
      }
    }
    const walked = found.slice(0, limit);
    const byFile = new Map<string, string[]>();
    for (const [index, symbol] of walked.entries()) {
      progress?.(index + 1, walked.length, `callers of ${symbol.name}`);
      const result = await this.walkCallers(walk, symbol.target, 1);
      const callers = typeof result === 'string' ? undefined : result.callers;
      const files = new Set(callers?.map((caller) => caller.item.uri));
      const text = callers ? `${symbol.name} (${callers.length} ${callers.length === 1 ? 'caller' : 'callers'} in ${files.size} ${files.size === 1 ? 'file' : 'files'})` : `${symbol.name} (callers unknown: ${result})`;
      byFile.set(symbol.file, [...(byFile.get(symbol.file) ?? []), text]);
    }
    const header = `Changes against '${base}' (merge base ${mergeBase.slice(0, 7)}) touch ${changed.size} ${changed.size === 1 ? 'file' : 'files'} and ${found.length} ${found.length === 1 ? 'symbol' : 'symbols'}:`;
    const symbolLines = [...byFile].map(([path, names]) => `${path}: ${names.join(', ')}`);
    const cut = found.length > walked.length ? `, ${found.length - walked.length} more symbols not walked, raise \`limit\`` : '';
    return [header, ...symbolLines, ...lines, `Checked: git diff against the merge base, uncommitted changes and new files included, callers one level up of ${walked.length} symbols${cut}, ${this.checked(walk)}`].join('\n');
  }

  /**
   * Finds a symbol by name, with near names labelled as near
   *
   * @param {string} languageId - Language identifier
   * @param {string} query - Name to find
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @returns {Promise<string>} Answer lines
   */
  async find(languageId: string, query: string, signal?: AbortSignal): Promise<string> {
    const walk = await this.begin(languageId, signal);
    if (typeof walk === 'string') {
      return walk;
    }
    const lookups = [...new Set([query.split('.').at(-1) ?? query, query.slice(0, 3)].filter(Boolean))];
    const symbols = new Map<string, { kind: number; location: Location; name: string }>();
    for (const lookup of lookups) {
      const answer = await this.client.sendRequest(languageId, walk.project.name, WorkspaceSymbolRequest.method, { query: lookup }, signal, walk.asked === 0);
      walk.asked += 1;
      const error = Answer.getError(answer);
      if (error) {
        return error;
      }
      for (const symbol of (Array.isArray(answer) ? answer : []) as { containerName?: string; kind: number; location: Location; name: string }[]) {
        const name = symbol.containerName ? `${symbol.containerName}.${symbol.name}` : symbol.name;
        symbols.set(`${symbol.location.uri}:${symbol.location.range.start.line}:${name}`, { kind: symbol.kind, location: symbol.location, name });
      }
    }
    const short = query.split('.').at(-1) ?? query;
    if (query.includes('.')) {
      for (const [key, symbol] of symbols) {
        if (!symbol.name.includes('.') && symbol.name === short) {
          const file = Uri.toPath(symbol.location.uri);
          const answer = await this.ask(walk, file, DocumentSymbolRequest.method, { textDocument: { uri: symbol.location.uri } });
          const found = this.flatten((Array.isArray(answer) ? answer : []) as LspSymbol[]).find((entry) => entry.selection.start.line === symbol.location.range.start.line && entry.name.endsWith(`.${short}`));
          symbols.set(key, { ...symbol, name: found?.name ?? symbol.name });
        }
      }
    }
    const all = [...symbols.values()];
    const exact = all.filter((symbol) => symbol.name === query || symbol.name.endsWith(`.${query}`) || (!query.includes('.') && symbol.name.split('.').at(-1) === short));
    const containing = all.filter((symbol) => !exact.includes(symbol) && symbol.name.toLowerCase().includes(short.toLowerCase())).slice(0, 10);
    const allowed = Math.max(2, Math.floor(short.length / 4));
    const near = exact.length ? [] : all.filter((symbol) => !containing.includes(symbol)).map((symbol) => ({ distance: this.levenshtein(symbol.name.split('.').at(-1) ?? symbol.name, short), symbol })).filter((entry) => entry.distance <= allowed).sort((left, right) => left.distance - right.distance).slice(0, 10);
    const line = (symbol: { kind: number; location: Location; name: string }) => `${this.place(walk, symbol.location.uri, symbol.location.range.start.line)} (${Graph.kinds[symbol.kind] ?? 'symbol'} ${symbol.name})`;
    const lines = exact.length ? [`'${query}' names ${exact.length} ${exact.length === 1 ? 'symbol' : 'symbols'}:`, ...exact.map(line)] : [`No symbol is named '${query}'.`];
    if (containing.length) {
      lines.push(`Names containing '${short}':`, ...containing.map(line));
    }
    if (near.length) {
      lines.push('Near names, not the name asked for:', ...near.map((entry) => `${line(entry.symbol)}, near: ${entry.distance} ${entry.distance === 1 ? 'letter differs' : 'letters differ'}`));
    }
    lines.push(`Checked: workspace symbols for ${lookups.map((lookup) => `'${lookup}'`).join(' and ')} in project '${walk.project.name}', ${all.length} symbols compared, ${this.checked(walk)}`);
    return lines.join('\n');
  }

  /**
   * Answers which files and symbols the most code depends on, as plain counts
   *
   * @param {string} languageId - Language identifier
   * @param {number} limit - Most files and symbols to list
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @param {Progress} [progress] - Reports each step
   * @returns {Promise<string>} Answer lines
   */
  async hotspots(languageId: string, limit: number, signal?: AbortSignal, progress?: Progress): Promise<string> {
    const walk = await this.begin(languageId, signal, progress);
    if (typeof walk === 'string') {
      return walk;
    }
    const files = await this.client.getProjectFiles(languageId, walk.project.name) ?? [];
    const imports = this.readImports(walk, files);
    const importers = new Map<string, number>();
    for (const targets of imports.values()) {
      for (const target of targets) {
        importers.set(target, (importers.get(target) ?? 0) + 1);
      }
    }
    const topFiles = [...importers].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).slice(0, limit);
    const counted: { files: number; name: string; place: string; references: number }[] = [];
    const scanned = topFiles.slice(0, 5);
    for (const [index, [path]] of scanned.entries()) {
      progress?.(index + 1, scanned.length, `references of the symbols in ${path}`);
      const absolute = resolve(walk.project.path, path);
      const uri = Uri.fromPath(absolute);
      const answer = await this.ask(walk, absolute, DocumentSymbolRequest.method, { textDocument: { uri } });
      for (const symbol of this.getTopLevel(answer).slice(0, 12)) {
        const selection = symbol.selectionRange ?? symbol.range ?? symbol.location?.range;
        if (!selection) {
          continue;
        }
        const position = this.symbolPosition(walk, uri, symbol.name, selection);
        const references = await this.ask(walk, absolute, ReferencesRequest.method, { context: { includeDeclaration: false }, position, textDocument: { uri } });
        const list = (Array.isArray(references) ? references : []) as Location[];
        counted.push({ files: new Set(list.map((reference) => reference.uri)).size, name: symbol.name, place: `${path}:${selection.start.line + 1}`, references: list.length });
      }
    }
    const topSymbols = counted.filter((symbol) => symbol.references).sort((left, right) => right.references - left.references || left.name.localeCompare(right.name)).slice(0, limit);
    const lines = [`Most imported files in project '${walk.project.name}':`, ...(topFiles.length ? topFiles.map(([path, count]) => `${path}: imported by ${count} ${count === 1 ? 'file' : 'files'}`) : ['No file imports another, by the import lines read.'])];
    lines.push('Most referenced symbols of those files:', ...(topSymbols.length ? topSymbols.map((symbol) => `${symbol.place}: ${symbol.name}, ${symbol.references} ${symbol.references === 1 ? 'reference' : 'references'} in ${symbol.files} ${symbol.files === 1 ? 'file' : 'files'}`) : ['None found.']));
    lines.push(`Checked: import lines of ${files.length} files read by pattern, references of ${counted.length} top-level symbols in the ${scanned.length} most imported files, ${this.checked(walk)}`);
    return lines.join('\n');
  }

  /**
   * Answers what reaches a symbol: its callers walked to a depth, and its other references
   *
   * @param {string} languageId - Language identifier
   * @param {string} name - Symbol name
   * @param {string | undefined} filePath - File that narrows the lookup
   * @param {number} depth - Levels of callers to walk
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @param {Progress} [progress] - Reports each step
   * @param {(target: Target) => Promise<string | undefined>} [notes] - Writes the notes line of the symbol
   * @returns {Promise<string>} Answer lines
   */
  async impact(languageId: string, name: string, filePath: string | undefined, depth: number, signal?: AbortSignal, progress?: Progress, notes?: (target: Target) => Promise<string | undefined>): Promise<string> {
    const walk = await this.begin(languageId, signal, progress);
    if (typeof walk === 'string') {
      return walk;
    }
    const target = await this.resolveTarget(languageId, name, filePath, signal);
    if (typeof target === 'string') {
      return target;
    }
    const levels = Math.min(Math.max(depth, 1), Graph.maxDepth);
    const result = await this.walkCallers(walk, target, levels);
    if (typeof result === 'string') {
      return result;
    }
    const where = this.place(walk, Uri.fromPath(target.file), target.position.line);
    const lines = [`Impact of ${target.name}, defined at ${where}`];
    for (let level = 1; level <= levels; level++) {
      const callers = result.callers.filter((caller) => caller.level === level).sort((left, right) => left.item.uri < right.item.uri ? -1 : left.item.uri > right.item.uri ? 1 : left.range.start.line - right.range.start.line);
      if (callers.length) {
        lines.push(`Level ${level}, ${callers.length} ${callers.length === 1 ? 'call' : 'calls'}:`);
        lines.push(...callers.map((caller) => `${this.place(walk, caller.item.uri, caller.range.start.line)} (in ${caller.item.name}, calls ${caller.via})`));
      }
    }
    if (!result.callers.length) {
      lines.push(result.hierarchy ? 'Nothing calls it.' : 'The language server has no call hierarchy for it, so only its references are listed.');
    }
    if (result.weak.length) {
      lines.push(`Also referenced, not as a call (weak: a reference, not a call), ${result.weak.length}:`, ...result.weak.map((reference) => this.place(walk, reference.uri, reference.range.start.line)));
    }
    const files = new Set([...result.callers.map((caller) => caller.item.uri), ...result.references.map((reference) => reference.uri)]);
    const noteLine = await notes?.(target);
    if (noteLine) {
      lines.push(noteLine);
    }
    lines.push(`Checked: incoming calls ${levels} ${levels === 1 ? 'level' : 'levels'} deep and references of ${target.name} in project '${walk.project.name}', ${result.callers.length} calls and ${result.references.length} references in ${files.size} files, ${this.checked(walk)}`);
    return lines.join('\n');
  }

  /**
   * Answers how the project is put together: each file, its size and top-level symbols, then which file imports which
   *
   * @param {string} languageId - Language identifier
   * @param {number} limit - Most files to describe
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @param {Progress} [progress] - Reports each step
   * @returns {Promise<string>} Answer lines
   */
  async overview(languageId: string, limit: number, signal?: AbortSignal, progress?: Progress): Promise<string> {
    const walk = await this.begin(languageId, signal, progress);
    if (typeof walk === 'string') {
      return walk;
    }
    const all = (await this.client.getProjectFiles(languageId, walk.project.name) ?? []).sort();
    const files = all.slice(0, limit);
    const lines: string[] = [];
    let total = 0;
    for (const [index, file] of files.entries()) {
      progress?.(index + 1, files.length, `symbols of ${relative(walk.project.path, file)}`);
      const uri = Uri.fromPath(file);
      const count = this.read(walk, uri).length;
      total += count;
      const answer = await this.ask(walk, file, DocumentSymbolRequest.method, { textDocument: { uri } });
      const names = this.getTopLevel(answer).map((symbol) => symbol.name);
      const shown = names.length > 8 ? `${names.slice(0, 8).join(', ')} and ${names.length - 8} more` : names.join(', ');
      lines.push(`${relative(walk.project.path, file)} (${count} ${count === 1 ? 'line' : 'lines'})${shown ? `: ${shown}` : ''}`);
    }
    const imports = this.readImports(walk, files);
    const importLines = [...imports].filter(([, targets]) => targets.length).map(([path, targets]) => `${path} imports ${targets.join(', ')}`);
    const cut = all.length > files.length ? `, ${all.length - files.length} more files not described, raise \`limit\`` : '';
    const excluded = this.client.getExcludedTestFolders(languageId);
    const left = excluded.length ? `, ${excluded.map((folder) => `${folder}/`).join(' and ')} left out by the file patterns` : '';
    return [`Project '${walk.project.name}', ${all.length} files, ${total} lines in the ${files.length} described:`, ...lines, 'Imports between files:', ...(importLines.length ? importLines : ['None found by the import lines read.']), `Checked: top-level document symbols of ${files.length} files and their import lines read by pattern${cut}${left}, ${this.checked(walk)}`].join('\n');
  }

  /**
   * Answers one card about a symbol: where, its code, its docs, what it calls, what calls it
   *
   * @param {string} languageId - Language identifier
   * @param {string} name - Symbol name
   * @param {string | undefined} filePath - File that narrows the lookup
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @param {(target: Target) => Promise<string | undefined>} [notes] - Writes the notes line of the symbol
   * @returns {Promise<string>} Answer lines
   */
  async symbol(languageId: string, name: string, filePath: string | undefined, signal?: AbortSignal, notes?: (target: Target) => Promise<string | undefined>): Promise<string> {
    const walk = await this.begin(languageId, signal);
    if (typeof walk === 'string') {
      return walk;
    }
    const target = await this.resolveTarget(languageId, name, filePath, signal);
    if (typeof target === 'string') {
      return target;
    }
    const uri = Uri.fromPath(target.file);
    const code = this.read(walk, uri);
    const last = Math.min(target.range.end.line, target.range.start.line + 14);
    const lines = [`${target.name} at ${this.relativePath(walk, uri)}:${target.range.start.line + 1}${target.range.end.line > target.range.start.line ? `-${target.range.end.line + 1}` : ''}`];
    for (let line = target.range.start.line; line <= last; line++) {
      lines.push(`${line + 1}: ${code[line] ?? ''}`);
    }
    if (target.range.end.line > last) {
      lines.push(`... ${target.range.end.line - last} more lines`);
    }
    const hover = await this.ask(walk, target.file, HoverRequest.method, { position: target.position, textDocument: { uri } }) as { contents?: unknown } | null;
    const contents = hover?.contents;
    const docs = (Array.isArray(contents) ? contents : [contents]).map((part) => typeof part === 'string' ? part : (part as { value?: string } | undefined)?.value ?? '').join('\n').trim();
    if (docs && !Answer.getError(hover)) {
      const docLines = docs.split('\n');
      lines.push('Docs:', ...docLines.slice(0, 10), ...(docLines.length > 10 ? [`... ${docLines.length - 10} more lines`] : []));
    }
    const prepared = await this.prepare(walk, target);
    const item = typeof prepared === 'string' ? undefined : prepared[0];
    if (item) {
      const outgoing = await this.ask(walk, target.file, CallHierarchyOutgoingCallsRequest.method, { item });
      const calls = (Array.isArray(outgoing) ? outgoing : []) as CallHierarchyOutgoingCall[];
      const own = calls.filter((call) => !this.relativePath(walk, call.to.uri).startsWith('..') && !this.relativePath(walk, call.to.uri).includes('node_modules'));
      const outside = calls.length - own.length;
      const elsewhere = outside ? `, and ${outside} outside the project, like libraries and built-ins` : '';
      lines.push(calls.length ? `Calls ${own.length} in the project${own.length ? `: ${own.map((call) => `${call.to.name} (${this.relativePath(walk, call.to.uri)}:${call.to.selectionRange.start.line + 1})`).join(', ')}` : ''}${elsewhere}.` : 'Calls nothing.');
      const incoming = await this.ask(walk, target.file, CallHierarchyIncomingCallsRequest.method, { item });
      const callers = (Array.isArray(incoming) ? incoming : []) as CallHierarchyIncomingCall[];
      const sites = callers.reduce((sum, call) => sum + Math.max(call.fromRanges.length, 1), 0);
      const callerFiles = new Set(callers.map((call) => call.from.uri)).size;
      lines.push(`Called from ${sites} ${sites === 1 ? 'place' : 'places'} in ${callerFiles} ${callerFiles === 1 ? 'file' : 'files'}, get_impact lists them.`);
    }
    const referenced = await this.ask(walk, target.file, ReferencesRequest.method, { context: { includeDeclaration: false }, position: target.position, textDocument: { uri } });
    const references = (Array.isArray(referenced) ? referenced : []) as Location[];
    const referenceFiles = new Set(references.map((reference) => reference.uri)).size;
    lines.push(`Referenced ${references.length} ${references.length === 1 ? 'time' : 'times'} in ${referenceFiles} ${referenceFiles === 1 ? 'file' : 'files'}.`);
    const noteLine = await notes?.(target);
    if (noteLine) {
      lines.push(noteLine);
    }
    lines.push(`Checked: definition, hover${item ? ', outgoing and incoming calls' : ''} and references of ${target.name} in project '${walk.project.name}', ${this.checked(walk)}`);
    return lines.join('\n');
  }

  /**
   * Answers which tests reach a symbol, through its callers and references
   *
   * @param {string} languageId - Language identifier
   * @param {string} name - Symbol name
   * @param {string | undefined} filePath - File that narrows the lookup
   * @param {number} depth - Levels of callers to walk
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @param {Progress} [progress] - Reports each step
   * @returns {Promise<string>} Answer lines
   */
  async tests(languageId: string, name: string, filePath: string | undefined, depth: number, signal?: AbortSignal, progress?: Progress): Promise<string> {
    const walk = await this.begin(languageId, signal, progress);
    if (typeof walk === 'string') {
      return walk;
    }
    const target = await this.resolveTarget(languageId, name, filePath, signal);
    if (typeof target === 'string') {
      return target;
    }
    const levels = Math.min(Math.max(depth, 1), Graph.maxDepth);
    const result = await this.walkCallers(walk, target, levels);
    if (typeof result === 'string') {
      return result;
    }
    const found = new Map<string, string>();
    for (const caller of result.callers) {
      const path = this.relativePath(walk, caller.item.uri);
      if (this.isTest(path)) {
        found.set(`${path}:${caller.range.start.line}`, `${this.place(walk, caller.item.uri, caller.range.start.line)} (in ${caller.item.name}, ${caller.level} ${caller.level === 1 ? 'call' : 'calls'} away)`);
      }
    }
    for (const reference of result.weak) {
      const path = this.relativePath(walk, reference.uri);
      if (this.isTest(path) && !found.has(`${path}:${reference.range.start.line}`)) {
        found.set(`${path}:${reference.range.start.line}`, `${this.place(walk, reference.uri, reference.range.start.line)} (weak: a reference, not a call)`);
      }
    }
    const excluded = this.client.getExcludedTestFolders(languageId);
    const left = excluded.length ? `the project's file patterns leave out ${excluded.map((folder) => `${folder}/`).join(' and ')}, so tests there were not opened; add them to the project's include patterns` : '';
    const lines = found.size ? [`${found.size} ${found.size === 1 ? 'test place reaches' : 'test places reach'} ${target.name}:`, ...found.values()] : [`No test reaches ${target.name} within ${levels} ${levels === 1 ? 'call' : 'calls'}.${left ? ` T${left.slice(1)}.` : ''}`];
    lines.push(`Checked: incoming calls ${levels} ${levels === 1 ? 'level' : 'levels'} deep and references of ${target.name}, kept where the file is a test file${found.size && left ? `, ${left}` : ''}, ${this.checked(walk)}`);
    return lines.join('\n');
  }

  /**
   * Answers whether one symbol reaches another through calls, and the path when it does
   *
   * @param {string} languageId - Language identifier
   * @param {string} from - Symbol to start from
   * @param {string} to - Symbol to reach
   * @param {string | undefined} filePath - File that narrows the lookup of `from`
   * @param {number} depth - Most calls to follow
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @param {Progress} [progress] - Reports each step
   * @returns {Promise<string>} Answer lines
   */
  async trace(languageId: string, from: string, to: string, filePath: string | undefined, depth: number, signal?: AbortSignal, progress?: Progress): Promise<string> {
    const walk = await this.begin(languageId, signal, progress);
    if (typeof walk === 'string') {
      return walk;
    }
    const start = await this.resolveTarget(languageId, from, filePath, signal);
    if (typeof start === 'string') {
      return start;
    }
    const end = await this.resolveTarget(languageId, to, undefined, signal);
    if (typeof end === 'string') {
      return end;
    }
    const prepared = await this.prepare(walk, start);
    if (typeof prepared === 'string' || !prepared.length) {
      return `The language server has no call hierarchy for ${start.name}, so its calls cannot be followed.\nChecked: call hierarchy of ${start.name}, ${this.checked(walk)}`;
    }
    const goal = Uri.fromPath(end.file);
    const reached = (item: CallHierarchyItem) => item.uri === goal && item.range.start.line <= end.position.line && end.position.line <= item.range.end.line && item.name === (end.name.split('.').at(-1) ?? end.name);
    const levels = Math.min(Math.max(depth, 1), Graph.maxDepth + 1);
    type Step = { at?: Range; item: CallHierarchyItem; parent?: Step };
    let frontier: Step[] = prepared.map((item) => ({ item }));
    const seen = new Set(frontier.map((step) => `${step.item.uri}:${step.item.selectionRange.start.line}`));
    let visited = frontier.length;
    let hit: Step | undefined;
    for (let level = 1; level <= levels && frontier.length && !hit; level++) {
      const next: Step[] = [];
      for (const [index, step] of frontier.entries()) {
        progress?.(index + 1, frontier.length, `level ${level}: calls of ${step.item.name}`);
        const answer = await this.ask(walk, Uri.toPath(step.item.uri), CallHierarchyOutgoingCallsRequest.method, { item: step.item });
        for (const call of (Array.isArray(answer) ? answer : []) as CallHierarchyOutgoingCall[]) {
          const child: Step = { item: call.to, parent: step, ...(call.fromRanges[0] ? { at: call.fromRanges[0] } : {}) };
          if (reached(call.to)) {
            hit = child;
            break;
          }
          const key = `${call.to.uri}:${call.to.selectionRange.start.line}`;
          if (!seen.has(key)) {
            seen.add(key);
            next.push(child);
            visited += 1;
          }
        }
        if (hit) {
          break;
        }
      }
      frontier = next;
    }
    const checked = `Checked: outgoing calls breadth first from ${start.name}, up to ${levels} calls, ${visited} symbols visited, ${this.checked(walk)}`;
    if (!hit) {
      return [`${start.name} does not reach ${end.name} within ${levels} calls.`, 'Calls through an interface, a callback or a value passed around are not followed by the language server, so a path through those is not seen (weak: absence of a path is not proof).', checked].join('\n');
    }
    const path: Step[] = [];
    for (let step: Step | undefined = hit; step; step = step.parent) {
      path.unshift(step);
    }
    const lines = [`${start.name} reaches ${end.name} in ${path.length - 1} ${path.length === 2 ? 'call' : 'calls'}:`];
    for (const [index, step] of path.entries()) {
      const parent = step.parent;
      const at = step.at && parent ? `, called at ${this.place(walk, parent.item.uri, step.at.start.line)}` : '';
      lines.push(`${index + 1}. ${step.item.name} (${this.relativePath(walk, step.item.uri)}:${step.item.selectionRange.start.line + 1})${at}`);
    }
    lines.push(checked);
    return lines.join('\n');
  }
}
