# Contributing to Bookend

Thanks for helping. Bookend keeps other people's books. Changes that keep the owner in charge (suggestions they can check, nothing hidden, numbers that add up) are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Bookend uses only what comes with Node.

```bash
npm run dev     # the app at http://localhost:8080
npm test        # run the tests (they use a pretend AI service)
npm run build   # after changing src/, copy it into the demo's engine
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the app, its API, uploads and exports. |
| `src/importers.js` | Reads bank exports: CSV files in many layouts, and OFX/QFX files. |
| `src/categorise.js` | Learns your categories from your choices, and asks the AI only about new payees. |
| `src/receipts.js` | Reads receipts and matches them to transactions. |
| `src/ledger.js` | Transactions, categories, receipts and settings, kept in the data folder. |
| `src/summary.js` | Monthly summaries and exports for your accountant. |
| `src/sorting.js` | Sorting new transactions: your rules and answers first, then the AI, then questions. |
| `src/api.js` | The app's JSON API, shared by the server and the demo. |
| `scripts/build-engine.mjs` | Copies `src/` into `site/shared/engine.js` for the demo. Run `npm run build` after changing `src/`. |
| `site/app/` | The app. Also the demo. |
| `test/` | Tests using Node's built-in test runner and a pretend AI service. |

## Guidelines

- **The owner decides.** Bookend suggests; nothing it guesses is final until a rule the owner made, or the owner, says so.
- **The numbers add up.** Amounts are whole cents. Totals and imports need a test.
- **No dependencies.** The server uses only Node; the pages use only the browser.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
