# Repository Guidelines

Get To Work is a DSH Desktop and Web plugin for personal schedules and tasks across WeCom and Feishu. See `docs/` for the approved scope, release plan and validation checklist.

## Project Structure

`src/host.js` registers the DSH owner route. `src/workspace.js` coordinates sync, planning, advice and confirmed writes. The React entry in `src/client.jsx` contributes the sidebar and main panel. `cordis.patch.yml` adds the plugin to a profile. Keep scripts in `scripts/`, checks in `tests/`, synthetic examples in `src/demo.js`, screenshots in `docs/assets/` and generated bundles in the ignored `lib/` directory.

## Build, Test, and Development

Use Node.js `^24.22.3 || >=26.13.1` with npm. Point `DSH_CLI` at DSH `0.4.0-rc.2` as described in `README.md`.

- `npm ci` installs locked development dependencies.
- `npm run build` bundles the client with esbuild. DSH supplies React.
- `npm run dev` starts a DSH Web profile with synthetic data. Append `-- --empty` to check the unconfigured state.
- `npm run dev:desktop` starts an isolated macOS Desktop instance.
- `npm test` builds and runs Node test cases.
- `npm run test:dsh` runs Playwright against a temporary DSH instance. Set `DSH_MOCK_DIR` for the keyless model test and `DSH_CONNECTORS_DIR` for the official connector test with synthetic CLI processes on macOS or Linux.
- `npm pack` builds a local installable archive.

## Coding Style and Naming

Use two spaces for JavaScript, JSX, and nested Markdown lists. Prefer ESM, single quotes and descriptive camelCase names. Use backticks for commands and paths. No formatter or linter is configured.

## Testing

Use `node:test` with descriptive behavior names in `*.test.js`. Add regression tests for fixes and keep browser checks in `*.e2e.js`. Use synthetic identities for automated tests. Never commit sign-in URLs, credentials or account data. No coverage threshold is configured.

## Commits and Pull Requests

Use short, imperative subjects such as `Document local setup`. Keep each commit focused on one change.

In pull requests, explain the change and its purpose, link related issues, and list the checks you ran and their results. Include screenshots for visible UI changes. If a check could not run, explain why.
