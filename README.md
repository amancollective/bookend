<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/bookend-logo-on-dark.svg">
    <img src="assets/brand/bookend-logo.svg" alt="Bookend" width="300">
  </picture>
</p>

<p align="center"><b>Books kept current, without the monthly catch-up.</b><br>Bookend sorts your business's bank transactions into categories the way you would, matches receipts, asks you only about the ones it can't be sure of, and gives you and your accountant a one-page summary each month. You host it.</p>

<p align="center">
  <a href="https://amancollective.github.io/bookend/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#ai-sorting">AI sorting</a> ·
  <a href="#importing-bank-files">Importing bank files</a>
</p>

![Bookend's month page for a made-up bakery: money in, money out and what's left over, a six-month chart, spending by category, and a question about a Home Depot purchase with the answer Bookend suggests.](docs/example.png)

## What it does

Most small businesses leave the books until the end of the month, or the end of the year, and then spend a weekend working out what each line on the bank statement was. Bookend keeps up as you go.

1. **Import.** Download your business account's transactions from your bank as a CSV, OFX or QFX file, and drop it in. Bookend reads most banks' layouts and skips anything it already has.
2. **Sort.** Your rules and your past answers sort every payee you've seen before. Payees it hasn't seen go to an AI model, if you add a key, and it only sorts the ones it's sure of.
3. **Answer.** Everything else becomes a question in plain words, like "Was this for the bakery or for home?" Your answer covers that payee from then on.
4. **Send.** Download the month's summary and a file of transactions with their categories for your accountant.

Also:

- **Receipts.** Add photos or PDFs. Bookend matches each one to its transaction by amount and date. When a tip changed the total, it suggests the likely transaction and you choose. With an AI key, it reads the vendor, date and total for you.
- **A monthly summary.** Money in and out by category, what's left over, and how many spends of $75 or more have a receipt. Transfers between your accounts and personal spending are shown apart and not counted.
- **You can check the AI.** Everything the AI sorted is marked, and one press marks a month's worth as checked. It never learns from its own guesses, only from you.

[Try the demo](https://amancollective.github.io/bookend/app/). It runs in your browser with a made-up bakery and three months of transactions. Nothing is sent anywhere, and in the demo new payees become questions instead of going to an AI. The **Import** page has a sample bank file to try.

**What it doesn't do.** Bookend doesn't connect to your bank (you download the file yourself, which takes a minute a month), file taxes, send invoices, run payroll or do double-entry accounting. It doesn't post anything to QuickBooks or Xero: it gives your accountant a CSV to use however they work. It's for one business and one person sharing one password.

## Install it

**To try it on your own computer:** you need [Node.js](https://nodejs.org) 22 or newer. Bookend has no other dependencies.

```bash
git clone https://github.com/amancollective/bookend.git
cd bookend
npm start
```

Open [http://localhost:8080](http://localhost:8080). Without a password it only answers on that computer, which is fine if that's where you'll use it.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. You can leave `BOOKEND_AI_KEY` empty and add a key in the app later. Set `TZ` to your time zone, such as `America/Chicago`. Your data is kept on a disk, which needs one of Render's paid plans. Sign in with the `BOOKEND_PASSWORD` that Render made for you, under **Environment**.

**With Docker:**

```bash
docker build -t bookend .
docker run -d -p 8080:8080 -v bookend-data:/data \
  -e BOOKEND_PASSWORD='choose-a-long-password' \
  -e TZ='America/Chicago' \
  bookend
```

Put it behind your usual HTTPS proxy, and set `BOOKEND_TRUST_PROXY=1` if the proxy is on another machine.

## First steps

1. In **Settings**, write a sentence about what your business does, and set your currency.
2. In **Categories and rules**, rename or add categories so they match the ones your accountant uses. Add a rule or two for payees whose names change each time, such as payroll or your card processor.
3. In **Import**, choose your bank file. Check the preview, then import it.
4. Answer the **Questions**. Next month there'll be fewer.

## Importing bank files

On your bank's website, open your business account's transactions and look for **Download** or **Export**. Choose CSV, or OFX/QFX (sometimes called Quicken, Money or Web Connect).

- Bookend works out which columns hold the date, description and amount, including files with separate money-in and money-out columns, a few lines of account details above the header, amounts like `(1,234.56)` or `12.00 DR`, and dates written day first or month first. If it gets a column wrong, choose it yourself in the preview.
- Importing the same file twice, or two files that overlap, is fine: Bookend skips transactions it already has. Two identical transactions on the same day in one file are both kept.
- To undo an import, remove it under **Files you imported**.

## AI sorting

AI sorting is optional. Without a key, Bookend still sorts everything it can from your rules and past answers, and asks you about the rest.

With a key from [Anthropic](https://console.anthropic.com) (Claude) or [OpenAI](https://platform.openai.com), entered in **Settings** or set as `BOOKEND_AI_KEY`:

- **What's sent.** The date, description and amount of transactions from payees Bookend hasn't seen before, your category names, a sentence about your business, and up to 30 of your past answers as examples. Receipts you add are sent so the AI can read them. Nothing else leaves your server, and the key never goes to the browser.
- **What it decides.** The AI gives each transaction a category and says how sure it is. Bookend sorts it only if it's at least as sure as your setting (80% to start); otherwise it becomes a question, often with the AI's own question, like "Was this for the bakery or for home?"
- **What it costs.** You pay the AI service for what you use. Bookend asks about up to 25 transactions in one request, and a small business's month is usually a few requests. **Settings** has a monthly limit (200 requests to start) and shows how many you've used.
- **Which model.** `claude-opus-5-5` on Claude, or `gpt-4o-mini` on OpenAI, unless you name another model in Settings. `claude-haiku-5-5` costs less per request.

AI suggestions can be wrong. They're marked **AI** in Transactions until you check them, and Bookend never uses the AI's guesses to sort later transactions.

## Receipts

Add photos or PDFs (up to 10 MB each) under **Receipts**. Bookend matches a receipt to a transaction when the amount is exact, the date is within a few days, and only one transaction fits. When a tip or a rounding difference changed the total, or two transactions look alike, it shows the likely ones and you choose. A receipt added before its bank file is matched when you import the file.

## Settings

| Setting | What it does |
| --- | --- |
| `BOOKEND_PASSWORD` | Your password. Needed on any server. Without it, Bookend only answers on the computer it runs on. |
| `BOOKEND_AI_KEY` | Optional. Your Claude or OpenAI API key, instead of entering it in the app. |
| `BOOKEND_AI_PROVIDER` | `anthropic` (the default) or `openai`. |
| `BOOKEND_AI_MODEL` | Optional. A different model name. |
| `TZ` | Your time zone, such as `America/New_York`, so dates are right. |
| `BOOKEND_SECRET` | Optional. Signs your sign-in cookie. Set a long random value so sign-ins survive restarts. |
| `BOOKEND_DATA_DIR` | Where everything is kept. Default `./data`. |
| `BOOKEND_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

Everything is kept in the data folder: `bookend.json` (transactions, categories, rules and receipt details), `config.json` (settings and your AI key, readable only by the account running Bookend) and `receipts/`. Back up that folder.

## How the numbers are worked out

Amounts are kept in whole cents, exactly as the bank file has them. Money in and money out count transactions in income and expense categories; transfers and personal spending are left out, and anything not sorted yet is shown as a question, not guessed. "Left over" is money in minus money out, before tax. Bookend does the sorting and the sums, not accounting or tax advice.

## Making changes

```bash
npm test        # importing, sorting (with a pretend AI service), receipts, summaries, the server and the browser copy
npm run build   # copy src/ into site/shared/engine.js after you change it; the demo uses that copy
```

The demo on GitHub Pages runs the same code as the server (`src/`), on a pretend disk inside the browser tab. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Bookend is made by **Aman Dudeja**. If you'd like it set up for your business, or someone to look at the numbers it keeps, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Bookend is released under the [GNU Affero General Public Licence v3.0](LICENSE). You can use it and change it for free. If you change it and offer it to other people as a hosted service, you must share your changes under the same licence. We chose the AGPL because people trust a bookkeeping tool with their financial records, and they should always be able to see what a hosted copy does with them.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The bakery, payees and amounts in the demo are made up. Bank, payroll and AI service names belong to their owners, and Bookend isn't connected with any of them. The Bookend name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome, especially a sample of a bank file Bookend can't read (with the names and amounts changed). Start with [CONTRIBUTING.md](CONTRIBUTING.md).
