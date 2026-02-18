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
