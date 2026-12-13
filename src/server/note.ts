/**
 * Notes Kept On Symbols, Files And Projects
 *
 * @module server/note
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Client } from './client.js';
import type { NoteRow, Store } from './store.js';
import { Symbols, type Target } from './symbol.js';

/**
 * Where a note stands against the code as it is now
 *
 * @property {string} state - `current`, `changed`, `moved`, `orphaned` or `unchecked`
 * @property {string} text - The state in words, empty when current
 */
type NoteState = {
  state: 'changed' | 'current' | 'moved' | 'orphaned' | 'unchecked';
  text: string;
};

/**
 * Keeps what a reader learned about the code, on the symbol it is about
 *
 * A note on a symbol keeps a hash of the symbol's definition. When the note
 * is read, the definition is hashed again, so a note whose code changed is
 * shown as changed since, and a note whose symbol is gone as orphaned, never
 * silently as current. Notes need the shared database.
 *
 * @class Notes
 */
export class Notes {
  private client: Client;
  private execFileAsync = promisify(execFile);
  private store: Store | undefined;
  private symbols: Symbols;
  static readonly kinds = ['decision', 'dead_end', 'gotcha', 'reason'] as const;

  /**
   * Creates the notes of the running language servers
   *
   * @param {Client} client - Language server client
   * @param {Symbols} symbols - Resolves symbol names
   * @param {Store} [store] - Shared database, without it notes are not available
   */
  constructor(client: Client, symbols: Symbols, store?: Store) {
    this.client = client;
    this.store = store;
    this.symbols = symbols;
  }

  /**
   * Finds the project of a language server and the place a note is about
   *
   * @private
   * @param {string} languageId - Language identifier
   * @param {string | undefined} name - Symbol name, for a symbol note
   * @param {string | undefined} filePath - File, for a file note or to narrow the symbol
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @returns {Promise<{ file: string | null; project: { name: string; path: string }; target?: Target } | string>} The place, or why there is none
   */
  private async getPlace(languageId: string, name: string | undefined, filePath: string | undefined, signal?: AbortSignal): Promise<{ file: string | null; project: { name: string; path: string }; target?: Target } | string> {
    if (!this.store) {
      return 'Notes are kept in the shared database, and no settings file names one, see Shared Database in the README.';
    }
    const project = this.client.getProject(languageId);
    if (!project) {
      return `Language server '${languageId}' is not running, start it with start_server first.`;
    }
    if (name) {
      const found = filePath ? await this.symbols.resolve(resolve(filePath), name, signal) : await this.symbols.resolveName(languageId, name, signal);
      const target = typeof found === 'string' ? found : await this.symbols.resolve(found.file, found.name, signal);
      if (typeof target === 'string') {
        return target;
      }
      return { file: this.getRelative(project.path, target.file), project, target };
    }
    if (filePath) {
      const file = this.getRelative(project.path, resolve(filePath));
      if (isAbsolute(file) || file.startsWith('..')) {
        return `${filePath} is outside project '${project.name}'.`;
      }
      return { file, project };
    }
    return { file: null, project };
  }

  /**
   * Hashes a symbol's definition, with trailing spaces left out, so a note can tell when it changed
   *
   * @private
   * @param {Target} target - The symbol
   * @returns {string} First 16 hex digits of a SHA-256 of the definition
   */
  private getHash(target: Target): string {
    const lines = this.readLines(target.file).slice(target.range.start.line, target.range.end.line + 1).map((line) => line.trimEnd());
    return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
  }

  /**
   * Gets the commit a checkout is on
   *
   * @private
   * @param {string} path - Project path
   * @returns {Promise<string | null>} Short commit, or null outside git
   */
  private async getHead(path: string): Promise<string | null> {
    try {
      const { stdout } = await this.execFileAsync('git', ['rev-parse', '--short', 'HEAD'], { cwd: path, timeout: 10000 });
      return stdout.trim() || null;
    } catch {
      return null;
    }
  }

  /**
   * Makes a path relative to the project, with forward slashes
   *
   * @private
   * @param {string} root - Project path
   * @param {string} file - Absolute file path
   * @returns {string} Relative path
   */
  private getRelative(root: string, file: string): string {
    return relative(root, file).split('\\').join('/');
  }

  /**
   * Tells where a note stands against the code as it is now
   *
   * @private
   * @param {NoteRow} note - The note
   * @param {string} root - Project path
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @returns {Promise<NoteState>} Its state
   */
  private async getState(note: NoteRow, root: string, signal?: AbortSignal): Promise<NoteState> {
    if (!note.file) {
      return { state: 'current', text: '' };
    }
    const file = resolve(root, note.file);
    if (!existsSync(file)) {
      return { state: 'orphaned', text: `orphaned: ${note.file} is gone` };
    }
    if (!note.symbol) {
      return { state: 'current', text: '' };
    }
    const target = await this.symbols.resolve(file, note.symbol, signal);
    if (typeof target === 'string') {
      return target.startsWith('No symbol named') ? { state: 'orphaned', text: `orphaned: ${note.symbol} is gone from ${note.file}` } : { state: 'unchecked', text: `not checked: ${target.split('\n')[0]}` };
    }
    const now = this.getRelative(root, target.file);
    if (now !== note.file) {
      return { state: 'moved', text: `moved: ${note.symbol} is now in ${now}:${target.range.start.line + 1}` };
    }
    if (note.bodyHash && note.bodyHash !== this.getHash(target)) {
      return { state: 'changed', text: `saved on ${note.commit ?? 'an unknown commit'}, the code has changed since` };
    }
    return { state: 'current', text: '' };
  }

  /**
   * Reads the lines of a file from disk
   *
   * @private
   * @param {string} file - Absolute file path
   * @returns {string[]} Lines, empty when the file can't be read
   */
  private readLines(file: string): string[] {
    try {
      return readFileSync(file, 'utf8').split('\n');
    } catch {
      return [];
    }
  }

  /**
   * Writes a note as one line, with its state when it is not current
   *
   * @private
   * @param {NoteRow} note - The note
   * @param {NoteState} state - Its state
   * @returns {string} The line
   */
  private write(note: NoteRow, state: NoteState): string {
    const on = note.symbol ? `${note.symbol} (${note.file})` : note.file ?? 'the project';
    const replaces = note.replaces ? `, replaces #${note.replaces}` : '';
    const link = note.link ? ` See ${note.link}` : '';
    const where = state.text ? ` [${state.text}]` : '';
    return `#${note.id} ${note.kind} on ${on}, saved ${note.savedAt.slice(0, 10)}${note.commit ? ` on ${note.commit}` : ''} by ${note.savedBy}${replaces}${where}: ${note.body}${link}`;
  }

  /**
   * Lists the notes on a symbol, a file or a whole project, each checked against the code
   *
   * @param {string} languageId - Language identifier
   * @param {string | undefined} name - Symbol name
   * @param {string | undefined} filePath - File
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @returns {Promise<string>} Answer lines
   */
  async list(languageId: string, name: string | undefined, filePath: string | undefined, signal?: AbortSignal): Promise<string> {
    const place = await this.getPlace(languageId, name, filePath, signal);
    if (typeof place === 'string' || !this.store) {
      return place as string;
    }
    const scope = place.target ? `${place.target.name} (${place.file})` : place.file ?? `project '${place.project.name}'`;
    const notes = await this.store.loadNotes(place.project.name, place.file ?? undefined, place.target?.name);
    if (!notes.length) {
      return `No notes on ${scope}.\nChecked: notes in force on ${scope}, 0 notes`;
    }
    const counts = new Map<string, number>();
    const lines: string[] = [];
    for (const note of notes) {
      const state = await this.getState(note, place.project.path, signal);
      counts.set(state.state, (counts.get(state.state) ?? 0) + 1);
      lines.push(this.write(note, state));
    }
    const off = ['changed', 'moved', 'orphaned', 'unchecked'].filter((state) => counts.get(state)).map((state) => `${counts.get(state)} ${state}`);
    return [`${notes.length} ${notes.length === 1 ? 'note' : 'notes'} on ${scope}${off.length ? `, ${off.join(', ')}` : ''}:`, ...lines, `Checked: notes in force on ${scope}, each symbol's definition hashed again against the hash saved with its note`].join('\n');
  }

  /**
   * Writes the one line a symbol's answers carry when it has notes
   *
   * @param {Target} target - The symbol
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @returns {Promise<string | undefined>} The line, or nothing when there are no notes or no database
   */
  async line(target: Target, signal?: AbortSignal): Promise<string | undefined> {
    const project = this.store ? this.client.getProjectRoot(target.file) : undefined;
    if (!this.store || !project) {
      return undefined;
    }
    try {
      const notes = await this.store.loadNotes(project.name, this.getRelative(project.path, target.file), target.name);
      if (!notes.length) {
        return undefined;
      }
      let changed = 0;
      for (const note of notes) {
        if ((await this.getState(note, project.path, signal)).state !== 'current') {
          changed++;
        }
      }
      const kinds = [...new Set(notes.map((note) => note.kind))].join(', ');
      return `Notes: ${notes.length} (${kinds})${changed ? `, ${changed} changed since saved` : ''}, get_notes lists them.`;
    } catch {
      return undefined;
    }
  }

  /**
   * Saves a note, first showing the notes already on the same place
   *
   * A note with the same body as one in force on the same place is not saved
   * twice. A note that replaces another withdraws it, keeping the chain.
   *
   * @param {object} input - The note
   * @param {string} input.body - What the note says
   * @param {string} [input.filePath] - File, for a file note or to narrow the symbol
   * @param {string} input.kind - `decision`, `dead_end`, `gotcha` or `reason`
   * @param {string} input.languageId - Language identifier
   * @param {string} [input.link] - Where it was decided, like a Slack post
   * @param {number} [input.replaces] - Note this one replaces
   * @param {string} [input.symbol] - Symbol name
   * @param {AbortSignal} [signal] - Signal of the tool call
   * @returns {Promise<string>} Answer lines
   */
  async save(input: { body: string; filePath?: string; kind: string; languageId: string; link?: string; replaces?: number; symbol?: string }, signal?: AbortSignal): Promise<string> {
    const place = await this.getPlace(input.languageId, input.symbol, input.filePath, signal);
    if (typeof place === 'string' || !this.store) {
      return place as string;
    }
    const scope = place.target ? `${place.target.name} (${place.file}:${place.target.range.start.line + 1})` : place.file ?? `project '${place.project.name}'`;
    const existing = await this.store.loadNotes(place.project.name, place.file ?? undefined, place.target?.name);
    const scoped = existing.filter((note) => note.file === place.file && note.symbol === (place.target?.name ?? null));
    const same = scoped.find((note) => note.body.trim() === input.body.trim() && note.id !== input.replaces);
    if (same) {
      return `Note #${same.id} on ${scope} already says this, nothing was saved.`;
    }
    const saved = await this.store.saveNote(place.project.name, {
      body: input.body.trim(),
      bodyHash: place.target ? this.getHash(place.target) : null,
      commit: await this.getHead(place.project.path),
      file: place.file,
      kind: input.kind,
      link: input.link ?? null,
      replaces: input.replaces ?? null,
      symbol: place.target?.name ?? null
    });
    if (typeof saved === 'string') {
      return saved;
    }
    const others = scoped.filter((note) => note.id !== input.replaces);
    const lines = [`Saved note #${saved}, ${input.kind}, on ${scope}${input.replaces ? `, replacing #${input.replaces}` : ''}.`];
    if (others.length) {
      lines.push(`Also on ${scope}, check they still agree:`, ...others.map((note) => `#${note.id} ${note.kind}: ${note.body}`));
    }
    return lines.join('\n');
  }

  /**
   * Withdraws a note, which stays in the database but is no longer shown
   *
   * @param {string} languageId - Language identifier
   * @param {number} id - Note number
   * @returns {Promise<string>} Answer line
   */
  async withdraw(languageId: string, id: number): Promise<string> {
    const place = await this.getPlace(languageId, undefined, undefined);
    if (typeof place === 'string' || !this.store) {
      return place as string;
    }
    return await this.store.withdrawNote(place.project.name, id) ? `Withdrew note #${id} in project '${place.project.name}'.` : `Note #${id} is not a note in force in project '${place.project.name}'.`;
  }
}
