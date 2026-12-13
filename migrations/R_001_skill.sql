-- =============================================================================
-- R_001 - skill - the skills the server serves (repeatable)
-- =============================================================================

truncate skill;

insert into skill (name, description, body) values
  ('code-graph', 'Answer questions about how code connects with the mcp-lsp graph tools: where a symbol is, what calls it, what a change reaches, which tests cover it. Use before changing a function, when reviewing a branch, or when a question names a symbol.', $skill$# Code Graph

The graph tools ask the running language server, so every answer is what the compiler sees on the branch that is checked out. Start the server for the project first with `start_server`.

## Pick The Tool

- **Where is it:** `find_symbol` with a name or a part of one. It lists exact matches, names that contain it, and near names for a typo.
- **What is it:** `get_symbol` gives one card: the code, the docs, what it calls in the project, how many places call it and refer to it, and its notes.
- **What breaks if I change it:** `get_impact`, two levels up unless you pass `depth`.
- **How does A reach B:** `get_trace` with `from` and `to`, the shortest chain of calls.
- **Is it tested:** `get_tests`, the test files that reach it through callers or references.
- **What does this branch touch:** `get_changes` against `main` or another `base`, with callers one level up.
- **Where do I start in a new project:** `get_overview`, then `get_hotspots` for the most imported files and most used symbols.

## Read The Answer

- Every answer ends with a `Checked:` line. Read it before you rely on the answer: it says what was asked, at which commit, and how much came from the cache.
- A link marked weak rests on a reference rather than a call, like a type use or an import. Treat it as a lead to read, not a proven call.
- "No path" from `get_trace` or "no test reaches" from `get_tests` is not proof. It means none was found within the depth, often because a call goes through a callback, an event or a dynamic dispatch the language server cannot follow.
- No answer carries a score. When two results look alike, read the code of both.
- When a name matches several symbols, the answer lists them: pass `file_path`, or the name as `Container.name`.

## Before A Change

1. `get_symbol` on what you will change, and read its notes line.
2. `get_impact` on it, and open the level 1 callers whose arguments or return value you change.
3. `get_tests` to know which tests to run.
4. After the change, `get_changes` to see what the branch touches, and run those tests.$skill$),
  ('code-notes', 'Leave and read notes on code with mcp-lsp: decisions, reasons, dead ends and gotchas kept on the symbol they are about. Use when you learn something about a symbol the next reader should know, or when an answer shows a notes line.', $skill$# Code Notes

A note keeps what you learned about the code, on the symbol, file or project it is about, so the next reader meets it while doing the work. Notes need the shared database.

## When To Save One

- **decision:** a choice that looks odd without its context, like keeping a list in sync with the README.
- **reason:** why the code is the way it is, when the code cannot say it.
- **dead_end:** an approach that was tried and failed, so nobody tries it again.
- **gotcha:** a trap, like a handler that runs twice on restart.

Save what the code cannot tell. A note that repeats the code, or the docs above it, is noise. Pass `link` when the decision was made in a Slack thread or a pull request, so the two point at each other.

## Read Them

- `get_symbol`, `get_impact` and `get_hover` (with a `symbol`) add a `Notes:` line when a symbol has notes. Read them with `get_notes` before you change the symbol.
- A note marked changed was saved before its code changed. Check it still holds, then save a new one with `replaces`, or withdraw it.
- A note marked moved follows a symbol that is now in another file. A note marked orphaned is about a symbol or file that is gone: withdraw it, or save it again on the code that took its place.
- `get_notes` with no symbol and no file lists every note of the project, the orphaned ones included.

## Keep Them True

- `save_note` lists the notes already on the same place. Read them: if the new note contradicts one, replace it with `replaces` instead of adding a second voice.
- `withdraw_note` hides a note that no longer holds. Nothing is deleted, so the chain of replaced notes stays readable in the database.$skill$);
