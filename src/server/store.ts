/**
 * Database of Languages, Projects and Running Servers
 *
 * @module server/store
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { Settings } from './settings.js';

type Sql = ReturnType<typeof postgres>;

/**
 * A file from the `migrations` folder
 *
 * @property {string} name - Name after the number, like `initial_schema`
 * @property {string} path - Path of the file
 * @property {number} version - Number of a versioned file, 0 for a repeatable one
 */
type Migration = {
  name: string;
  path: string;
  version: number;
};

/**
 * One line of what an import did
 *
 * @property {string} kind - `language`, `project` or `checkout`
 * @property {string} name - Name of the language or project
 * @property {string} state - `imported`, `kept` or `skipped`
 */
export type ImportRow = {
  kind: string;
  name: string;
  state: string;
};

/**
 * A note on a symbol, a file or a project
 *
 * @property {string} body - What the note says
 * @property {string | null} bodyHash - Hash of the symbol's definition when the note was saved
 * @property {string | null} commit - Commit the note was saved on
 * @property {string | null} file - File relative to the project, null for a project note
 * @property {number} id - Note number
 * @property {string} kind - `decision`, `dead_end`, `gotcha` or `reason`
 * @property {string | null} link - Where it was decided, like a Slack post
 * @property {number | null} replaces - Note this one replaces
 * @property {string} savedAt - When it was saved
 * @property {string} savedBy - Who saved it, the computer and the database user
 * @property {string | null} symbol - Symbol name, null for a file or project note
 */
export type NoteRow = {
  body: string;
  bodyHash: string | null;
  commit: string | null;
  file: string | null;
  id: number;
  kind: string;
  link: string | null;
  replaces: number | null;
  savedAt: string;
  savedBy: string;
  symbol: string | null;
};

/**
 * A language server another process started on this computer
 *
 * @property {string} language - Language identifier
 * @property {number} pid - Process id of the language server
 * @property {string} project - Project name
 * @property {string} startedBy - Who started it, like `mcp-lsp 4821`
 */
export type RunningRow = {
  language: string;
  pid: number;
  project: string;
  startedBy: string;
};

/**
 * What `update` did
 *
 * @property {Migration[]} applied - Files applied by this call
 * @property {number} currentVersion - Schema version after the call
 * @property {ImportRow[]} imported - What the import of the lsp.json file did, when a file was given
 * @property {number} latestVersion - Highest version bundled with the package
 */
export type UpdateResult = {
  applied: { name: string; version: number }[];
  currentVersion: number;
  imported: ImportRow[];
  latestVersion: number;
};

/**
 * Reads and writes the `lsp` schema
 *
 * Holds the team's languages and projects, each computer's checkouts and last
 * defaults, and the language servers running now. Applies the bundled
 * migrations the way mcp-slack does: versioned files once, repeatable files
 * again when their checksum changes, each in its own transaction, under an
 * advisory lock.
 *
 * @class Store
 */
export class Store {
  private options: string | undefined;
  private pool: Sql | undefined;
  private settings: Settings;
  private static readonly connectTimeoutSeconds = 5;
  private static readonly lockKey = 7_311_450;

  /**
   * Creates a store for the database of the settings file
   *
   * @param {Settings} settings - Settings with the database connection
   * @param {string} [options] - Connection options, `LSP_DB_OPTIONS`, like `-c role=lsp_user`
   */
  constructor(settings: Settings, options?: string) {
    this.options = options?.trim() || undefined;
    this.settings = settings;
  }

  /**
   * Applies one bundled file in its own transaction
   *
   * @private
   * @param {Sql} sql - Connection to the database
   * @param {Migration} file - File to apply
   * @param {string} [checksum] - Checksum to store, for a repeatable file
   * @returns {Promise<void>}
   */
  private async apply(sql: Sql, file: Migration, checksum?: string): Promise<void> {
    const body = readFileSync(file.path, 'utf8');
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      if (checksum !== undefined) {
        await tx`
          insert into platform_repeatable (name, checksum) values (${file.name}, ${checksum})
          on conflict (name) do update set checksum = excluded.checksum, applied_at = now()
        `;
      }
    });
  }

  /**
   * Opens one connection, with the schema first in the search path
   *
   * @private
   * @returns {Sql} Connection handle
   */
  private connect(): Sql {
    const database = this.settings.getDatabase();
    return postgres({
      connect_timeout: Store.connectTimeoutSeconds,
      connection: { search_path: `${database.schema}, public`, ...(this.options ? { options: this.options } : {}) },
      database: database.name,
      host: database.host,
      max: 1,
      onnotice: () => { },
      password: database.password,
      port: database.port,
      username: database.user
    });
  }

  /**
   * Gets the version of the newest versioned file applied
   *
   * @private
   * @param {Sql} sql - Connection to the database
   * @returns {Promise<number>} Version, 0 for a new schema
   */
  private async getCurrentVersion(sql: Sql): Promise<number> {
    const rows = await sql<{ max: number | null }[]>`select max(version) as max from platform_migrations`;
    return rows[0]?.max ?? 0;
  }

  /**
   * Lists the files of the `migrations` folder bundled with the package
   *
   * @private
   * @returns {{ repeatable: Migration[]; versioned: Migration[] }} Versioned files by number, repeatable files by number
   */
  private getMigrations(): { repeatable: Migration[]; versioned: Migration[] } {
    const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');
    const repeatable: Migration[] = [];
    const versioned: Migration[] = [];
    for (const file of readdirSync(dir).sort()) {
      const numbered = /^(\d{4})_(.+)\.sql$/.exec(file);
      const again = /^R_(\d+)_(.+)\.sql$/.exec(file);
      if (numbered?.[1] && numbered[2]) {
        versioned.push({ name: numbered[2], path: join(dir, file), version: Number(numbered[1]) });
      } else if (again?.[2]) {
        repeatable.push({ name: again[2], path: join(dir, file), version: 0 });
      }
    }
    return { repeatable, versioned: versioned.sort((left, right) => left.version - right.version) };
  }

  /**
   * Gets the pool the server shares, made at the first call
   *
   * @private
   * @returns {Sql} Pool of one connection
   */
  private getPool(): Sql {
    if (!this.pool) {
      this.pool = this.connect();
    }
    return this.pool;
  }

  /**
   * Records a language server this server started
   *
   * @param {number} pid - Process id of the language server
   * @param {string} language - Language identifier
   * @param {string} project - Project name
   * @returns {Promise<void>}
   */
  async addRunning(pid: number, language: string, project: string): Promise<void> {
    const computer = this.settings.getComputer().name;
    await this.getPool()`
      insert into running (computer, pid, language, project, started_by)
      select ${computer}, ${pid}, ${language}, id, ${`mcp-lsp ${process.pid}`} from project where name = ${project}
      on conflict (computer, pid) do update set language = excluded.language, project = excluded.project, started_by = excluded.started_by, started_at = now()
    `;
  }

  /**
   * Closes the shared pool
   *
   * @returns {Promise<void>}
   */
  async close(): Promise<void> {
    await this.pool?.end({ timeout: 5 });
    this.pool = undefined;
  }

  /**
   * Gets the project this computer started last for a language
   *
   * @param {string} language - Language identifier
   * @returns {Promise<string | undefined>} Project name, or undefined when none was started
   */
  async getDefault(language: string): Promise<string | undefined> {
    const rows = await this.getPool()<{ name: string }[]>`
      select project.name from session_default join project on project.id = session_default.project
      where computer = ${this.settings.getComputer().name} and language = ${language}
    `;
    return rows[0]?.name;
  }

  /**
   * Lists the language servers recorded as running on this computer for a language
   *
   * @param {string} language - Language identifier
   * @returns {Promise<RunningRow[]>} Recorded servers, stale ones included
   */
  async getRunning(language: string): Promise<RunningRow[]> {
    const rows = await this.getPool()<RunningRow[]>`
      select running.language, running.pid, project.name as project, running.started_by as "startedBy"
      from running join project on project.id = running.project
      where computer = ${this.settings.getComputer().name} and language = ${language}
      order by running.pid
    `;
    return rows.map((row) => ({ language: row.language, pid: row.pid, project: row.project, startedBy: row.startedBy }));
  }

  /**
   * Reads the language server answers kept for a project at a commit
   *
   * @param {string} project - Project name
   * @param {string} commit - Commit the answers were given on
   * @returns {Promise<Map<string, string>>} Answers as JSON text, by request
   */
  async loadAnswers(project: string, commit: string): Promise<Map<string, string>> {
    const rows = await this.getPool()<{ answer: string; request: string }[]>`
      select request, answer::text as answer from answer_cache
      where project = (select id from project where name = ${project}) and commit = ${commit}
    `;
    return new Map(rows.map((row) => [row.request, row.answer]));
  }

  /**
   * Reads the notes of a project still in force, on one file or symbol when given
   *
   * @param {string} project - Project name
   * @param {string} [file] - File relative to the project
   * @param {string} [symbol] - Symbol name in that file
   * @returns {Promise<NoteRow[]>} Notes, oldest first
   */
  async loadNotes(project: string, file?: string, symbol?: string): Promise<NoteRow[]> {
    const sql = this.getPool();
    const rows = await sql<{ body: string; body_hash: string | null; commit: string | null; file: string | null; id: string; kind: string; link: string | null; replaces: string | null; saved_at: Date; saved_by: string; symbol: string | null }[]>`
      select note.id, note.file, note.symbol, note.kind, note.body, note.body_hash, note.commit, note.link, note.replaces, note.saved_by, note.saved_at
      from note join project on project.id = note.project
      where project.name = ${project} and note.withdrawn_at is null
      ${file === undefined ? sql`` : sql`and note.file = ${file}`}
      ${symbol === undefined ? sql`` : sql`and note.symbol = ${symbol}`}
      order by note.id
    `;
    return rows.map((row) => ({
      body: row.body,
      bodyHash: row.body_hash,
      commit: row.commit,
      file: row.file,
      id: Number(row.id),
      kind: row.kind,
      link: row.link,
      replaces: row.replaces === null ? null : Number(row.replaces),
      savedAt: row.saved_at.toISOString(),
      savedBy: row.saved_by,
      symbol: row.symbol
    }));
  }

  /**
   * Reads the languages and projects, with this computer's checkouts as their paths
   *
   * A project with no checkout on this computer has no path, so it cannot
   * start here: it is left out of the servers and listed in `missing`.
   *
   * @returns {Promise<{ missing: string[]; servers: Record<string, unknown> }>} Servers in the shape of an lsp.json file, and the projects with no checkout here
   */
  async loadServers(): Promise<{ missing: string[]; servers: Record<string, unknown> }> {
    const computer = this.settings.getComputer().name;
    const sql = this.getPool();
    const languages = await sql<{ args: string[]; capabilities: unknown; command: string; configuration: unknown; env: Record<string, string>; extensions: string[]; id: string; init: string[]; settings: Record<string, unknown> }[]>`
      select id, command, args, env, extensions, init, configuration, capabilities, settings from language order by id
    `;
    const projects = await sql<{ description: string | null; language: string; name: string; path: string | null; patterns: Record<string, unknown>; preferences: Record<string, unknown>; url: string | null }[]>`
      select project_language.language, project.name, project.description, project.url, project.patterns, project.preferences, checkout.path
      from project_language
      join project on project.id = project_language.project
      left join checkout on checkout.project = project.id and checkout.computer = ${computer}
      order by project.name
    `;
    const missing = new Set<string>();
    const servers: Record<string, unknown> = {};
    for (const language of languages) {
      const own = projects.filter((project) => project.language === language.id);
      for (const project of own.filter((row) => !row.path)) {
        missing.add(project.name);
      }
      servers[language.id] = {
        args: language.args,
        ...(language.capabilities ? { capabilities: language.capabilities } : {}),
        command: language.command,
        ...(language.configuration ? { configuration: language.configuration } : {}),
        env: language.env,
        extensions: language.extensions,
        init: language.init,
        projects: own.filter((row) => row.path).map((row) => ({
          ...(row.description ? { description: row.description } : {}),
          name: row.name,
          path: row.path,
          patterns: row.patterns,
          preferences: row.preferences,
          ...(row.url ? { url: row.url } : {})
        })),
        settings: language.settings
      };
    }
    return { missing: [...missing].sort(), servers };
  }

  /**
   * Reads the skills the server serves
   *
   * @returns {Promise<{ body: string; description: string; name: string }[]>} Skills by name
   */
  async loadSkills(): Promise<{ body: string; description: string; name: string }[]> {
    const rows = await this.getPool()<{ body: string; description: string; name: string }[]>`select name, description, body from skill order by name`;
    return rows.map((row) => ({ body: row.body, description: row.description, name: row.name }));
  }

  /**
   * Forgets a language server that stopped
   *
   * @param {number} pid - Process id of the language server
   * @returns {Promise<void>}
   */
  async removeRunning(pid: number): Promise<void> {
    await this.getPool()`delete from running where computer = ${this.settings.getComputer().name} and pid = ${pid}`;
  }

  /**
   * Keeps a language server answer for a project at a commit
   *
   * @param {string} project - Project name
   * @param {string} commit - Commit the answer was given on
   * @param {string} request - Request, with paths relative to the project
   * @param {string} answer - Answer as JSON text, with paths relative to the project
   * @returns {Promise<void>}
   */
  async saveAnswer(project: string, commit: string, request: string, answer: string): Promise<void> {
    await this.getPool()`
      insert into answer_cache (project, commit, request, answer)
      select id, ${commit}, ${request}, (${answer}::text)::jsonb from project where name = ${project}
      on conflict do nothing
    `;
  }

  /**
   * Saves a note, withdrawing the note it replaces in the same transaction
   *
   * @param {string} project - Project name
   * @param {Omit<NoteRow, 'id' | 'savedAt' | 'savedBy'>} note - The note
   * @returns {Promise<number | string>} Number of the new note, or why it was not saved
   */
  async saveNote(project: string, note: Omit<NoteRow, 'id' | 'savedAt' | 'savedBy'>): Promise<number | string> {
    const computer = this.settings.getComputer().name;
    return await this.getPool().begin(async (sql) => {
      const [owner] = await sql<{ id: string }[]>`select id from project where name = ${project}`;
      if (!owner) {
        return `Project '${project}' is not in the database, run \`update\` first.`;
      }
      if (note.replaces !== null) {
        const replaced = await sql`
          update note set withdrawn_at = now(), withdrawn_by = ${computer} || ' as ' || current_user
          where id = ${note.replaces} and project = ${owner.id} and withdrawn_at is null
          returning id
        `;
        if (!replaced.length) {
          return `Note ${note.replaces} is not a note in force in project '${project}', nothing was saved.`;
        }
      }
      const [row] = await sql<{ id: string }[]>`
        insert into note (project, file, symbol, kind, body, body_hash, commit, link, replaces, saved_by)
        values (${owner.id}, ${note.file}, ${note.symbol}, ${note.kind}, ${note.body}, ${note.bodyHash}, ${note.commit}, ${note.link}, ${note.replaces}, ${computer} || ' as ' || current_user)
        returning id
      `;
      return Number(row?.id);
    }) as number | string;
  }

  /**
   * Remembers the project this computer started for a language
   *
   * @param {string} language - Language identifier
   * @param {string} project - Project name
   * @returns {Promise<void>}
   */
  async setDefault(language: string, project: string): Promise<void> {
    await this.getPool()`
      insert into session_default (computer, language, project)
      select ${this.settings.getComputer().name}, ${language}, id from project where name = ${project}
      on conflict (computer, language) do update set project = excluded.project, used_at = now()
    `;
  }

  /**
   * Brings the schema to the state bundled with the package, then imports an lsp.json file
   *
   * The import keeps whatever the database already has. A project's checkout
   * is added only when its path exists on this computer, others answer
   * `skipped`, since a path from another computer is wrong here.
   *
   * @param {string} [file] - Path of an lsp.json file to import, `LSP_FILE_PATH`
   * @param {AbortSignal} [signal] - Cancellation signal, checked between files
   * @returns {Promise<UpdateResult>} What was applied and imported
   * @throws {Error} When the database cannot be reached or the login does not own the schema
   */
  async update(file?: string, signal?: AbortSignal): Promise<UpdateResult> {
    const { repeatable, versioned } = this.getMigrations();
    const latestVersion = versioned.at(-1)?.version ?? 0;
    const database = this.settings.getDatabase();
    const sql = this.connect();
    try {
      await sql`select pg_advisory_lock(${Store.lockKey})`;
      try {
        await sql.unsafe(`create schema if not exists "${database.schema}"`);
        await sql`create table if not exists platform_migrations (version int primary key, name text not null, applied_at timestamptz not null default now())`;
        await sql`create table if not exists platform_repeatable (name text primary key, checksum text not null, applied_at timestamptz not null default now())`;
        const applied: { name: string; version: number }[] = [];
        const current = await this.getCurrentVersion(sql);
        for (const migration of versioned) {
          if (migration.version > current) {
            signal?.throwIfAborted();
            await this.apply(sql, migration);
            applied.push({ name: migration.name, version: migration.version });
          }
        }
        for (const migration of repeatable) {
          const checksum = createHash('sha256').update(readFileSync(migration.path)).digest('hex');
          const known = await sql<{ checksum: string }[]>`select checksum from platform_repeatable where name = ${migration.name}`;
          if (known[0]?.checksum !== checksum) {
            signal?.throwIfAborted();
            await this.apply(sql, migration, checksum);
            applied.push({ name: migration.name, version: 0 });
          }
        }
        const imported = file ? await this.importFile(sql, file) : [];
        return { applied, currentVersion: await this.getCurrentVersion(sql), imported, latestVersion };
      } finally {
        await sql`select pg_advisory_unlock(${Store.lockKey})`.catch(() => undefined);
      }
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'CONNECT_TIMEOUT' || code === 'EHOSTUNREACH') {
        throw new Error(`The database at ${database.host}:${database.port} is not reachable (${code}), start it or check the settings file`, { cause: error });
      }
      if (code === '42501') {
        throw new Error('`update` needs the owner of the schema and your database login is not it. Ask your database administrator to run it.', { cause: error });
      }
      throw error;
    } finally {
      await sql.end({ timeout: 5 });
    }
  }

  /**
   * Withdraws a note, which stays in the database but is no longer shown
   *
   * @param {string} project - Project name
   * @param {number} id - Note number
   * @returns {Promise<boolean>} True when a note in force was withdrawn
   */
  async withdrawNote(project: string, id: number): Promise<boolean> {
    const rows = await this.getPool()`
      update note set withdrawn_at = now(), withdrawn_by = ${this.settings.getComputer().name} || ' as ' || current_user
      where id = ${id} and withdrawn_at is null and project = (select id from project where name = ${project})
      returning id
    `;
    return rows.length > 0;
  }

  /**
   * Imports an lsp.json file through `import_file`
   *
   * @private
   * @param {Sql} sql - Connection to the database
   * @param {string} file - Path of the lsp.json file
   * @returns {Promise<ImportRow[]>} One row per language, project and checkout
   */
  private async importFile(sql: Sql, file: string): Promise<ImportRow[]> {
    const data = JSON.parse(readFileSync(file, 'utf8')) as { servers?: Record<string, { projects?: { name: string; path: string }[] }> };
    const missing = Object.values(data.servers ?? {}).flatMap((server) => server.projects ?? []).filter((project) => !existsSync(project.path)).map((project) => project.name);
    const rows = await sql<ImportRow[]>`select kind, name, state from import_file(${sql.json(data as never)}, ${this.settings.getComputer().name}, ${missing})`;
    return rows.map((row) => ({ kind: row.kind, name: row.name, state: row.state }));
  }
}
