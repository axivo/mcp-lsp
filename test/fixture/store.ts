/**
 * A store made up for the tests, holding in memory what the shared database holds
 *
 * It answers the calls the client, the graph tools, the notes and the skills
 * make, so their logic is tested with no database. The SQL itself is guarded
 * by `test/migrations.test.ts`.
 *
 * @module test/fixture/store
 * @author AXIVO
 * @license BSD-3-Clause
 */

import type { NoteRow, RunningRow, Store, UpdateResult } from '../../dist/server/store.js';

/**
 * The shared database, kept in memory
 */
export class MemoryStore {
  answers = new Map<string, string>();
  defaults = new Map<string, string>();
  notes: (NoteRow & { project: string; withdrawn: boolean })[] = [];
  running: (RunningRow & { language: string })[] = [];
  servers: Record<string, unknown>;
  skills: { body: string; description: string; name: string }[] = [];

  /**
   * Creates a store that serves the given languages and projects
   *
   * @param {Record<string, unknown>} servers - Servers in the shape of an lsp.json file
   */
  constructor(servers: Record<string, unknown> = {}) {
    this.servers = servers;
  }

  /**
   * Answers this store where the code takes a Store
   *
   * @returns {Store} The same store, typed as the real one
   */
  asStore(): Store {
    return this as unknown as Store;
  }

  /**
   * Records a language server as running
   */
  async addRunning(pid: number, language: string, project: string): Promise<void> {
    this.running = [...this.running.filter((row) => row.pid !== pid), { language, pid, project, startedBy: `mcp-lsp ${process.pid}` }];
  }

  /**
   * Closes nothing, there is no connection
   */
  async close(): Promise<void> {
  }

  /**
   * Answers the project last started for a language
   */
  async getDefault(language: string): Promise<string | undefined> {
    return this.defaults.get(language);
  }

  /**
   * Lists the language servers recorded as running for a language
   */
  async getRunning(language: string): Promise<RunningRow[]> {
    return this.running.filter((row) => row.language === language);
  }

  /**
   * Reads the answers kept for a project at a commit
   */
  async loadAnswers(project: string, commit: string): Promise<Map<string, string>> {
    const prefix = `${project}\n${commit}\n`;
    return new Map([...this.answers].filter(([key]) => key.startsWith(prefix)).map(([key, answer]) => [key.slice(prefix.length), answer]));
  }

  /**
   * Reads the notes in force, on one file or symbol when given
   */
  async loadNotes(project: string, file?: string, symbol?: string): Promise<NoteRow[]> {
    return this.notes
      .filter((note) => note.project === project && !note.withdrawn && (file === undefined || note.file === file) && (symbol === undefined || note.symbol === symbol))
      .map(({ project: _project, withdrawn: _withdrawn, ...note }) => note);
  }

  /**
   * Answers the servers given to the constructor
   */
  async loadServers(): Promise<{ missing: string[]; servers: Record<string, unknown> }> {
    return { missing: [], servers: this.servers };
  }

  /**
   * Answers the skills set by the test
   */
  async loadSkills(): Promise<{ body: string; description: string; name: string }[]> {
    return this.skills;
  }

  /**
   * Forgets a language server
   */
  async removeRunning(pid: number): Promise<void> {
    this.running = this.running.filter((row) => row.pid !== pid);
  }

  /**
   * Keeps an answer, the first one for a request wins
   */
  async saveAnswer(project: string, commit: string, request: string, answer: string): Promise<void> {
    const key = `${project}\n${commit}\n${request}`;
    if (!this.answers.has(key)) {
      this.answers.set(key, answer);
    }
  }

  /**
   * Saves a note, withdrawing the one it replaces
   */
  async saveNote(project: string, note: Omit<NoteRow, 'id' | 'savedAt' | 'savedBy'>): Promise<number | string> {
    if (note.replaces !== null) {
      const replaced = this.notes.find((row) => row.id === note.replaces && row.project === project && !row.withdrawn);
      if (!replaced) {
        return `Note ${note.replaces} is not a note in force in project '${project}', nothing was saved.`;
      }
      replaced.withdrawn = true;
    }
    const id = this.notes.length + 1;
    this.notes.push({ ...note, id, project, savedAt: new Date().toISOString(), savedBy: 'test-box', withdrawn: false });
    return id;
  }

  /**
   * Remembers the project started for a language
   */
  async setDefault(language: string, project: string): Promise<void> {
    this.defaults.set(language, project);
  }

  /**
   * Answers a schema already up to date
   */
  async update(): Promise<UpdateResult> {
    return { applied: [], currentVersion: 4, imported: [], latestVersion: 4 };
  }

  /**
   * Withdraws a note in force
   */
  async withdrawNote(project: string, id: number): Promise<boolean> {
    const note = this.notes.find((row) => row.id === id && row.project === project && !row.withdrawn);
    if (note) {
      note.withdrawn = true;
    }
    return Boolean(note);
  }
}
