# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Status

ContentArchive is in its initial state. No tech stack, build system, or source code has been established yet.

## File Structure

- Design documents (prompts and plans) should all be written to the `design` directory

## Tools

- Use `pnpm` to manage dependencies
- Use `fnm` to manage Node versions
- Use `uv` to run Python commands and manage Python dependencies - Always use style and syntax for Python 3.12
  - When installing dependencies, determine which will be required before installing, then add them all at once. (ie. `uv add numpy` + `uv add pillow` -> `uv add numpy pillow`)

## Assets

- Image and non-code assets required by the developed tool should be stored in the `assets` directory

## Repository

- GitHub: `git@github.com:Mullans/ContentArchive.git`
- Main branch: `main`

## Code Review Standards

When reviewing or analyzing code, verify claims at the operator level before filing an issue.
Specific patterns that must be checked before escalating:

- **Short-circuit guards**: `a && b && await fn()` — `fn()` only runs when all prior terms
  are truthy. Do not report "missing guard" if the guard already exists earlier in the same
  expression.
- **Null-safe operators**: Look for `?.` and `??` before claiming a property access will
  throw on undefined/null.
- **DOM teardown**: `innerHTML = ''` and `replaceChildren()` dereference old nodes along
  with their event listeners. Do not report listener accumulation without confirming that
  old nodes are retained somewhere.
- **Function error contracts**: Read a function's implementation before reporting that its
  callers don't handle rejections. Many functions catch internally and return `null`.
- **Intentional patterns**: `let` globals, silent `catch { continue }`, and test-only
  utility functions are often intentional. Check for evidence of intent (test hooks,
  fallback-by-design comments) before flagging as bugs.

Severity discipline:

- **Bug**: incorrect behavior observable at runtime.
- **Refactor/cleanup**: correct behavior, poor structure.
- **Performance**: correct behavior, inefficient execution.
- Do not file refactor or performance items as bugs. Keep severity honest so implementers
  can triage accurately.
