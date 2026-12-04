# Prince-kun Discord Bot

Prince-kun is a TypeScript Discord bot that runs a community server end to end. It handles day-to-day
moderation, automated server and shop announcements, role assignment, and a full storefront backend for
ItsMe Prince Shop on top of MySQL.

It is built for one specific community rather than as a general-purpose product: every command, embed,
permission check and role ID is tailored to the server it serves. The bot accepts both slash commands and
text prefix commands, and it keeps shop accounts, purchases, referrals and leaderboards in a MySQL database.

**Links**

- Showcase website: <https://prince-kun.vercel.app/>
- Discord server: <https://discord.gg/HgXNs4p5cx>
- Repository: <https://github.com/itsmeprinceyt/prince-kun-discord-bot>

## Table of contents

- [Overview](#overview)
- [Features](#features)
- [Slash command reference](#slash-command-reference)
- [Prefix command reference](#prefix-command-reference)
- [Message queue and rate limiting](#message-queue-and-rate-limiting)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Database](#database)
  - [Schema](#schema)
  - [Migrations](#migrations)
- [Available scripts](#available-scripts)
- [Adding a new command](#adding-a-new-command)
- [Contributing](#contributing)

## Overview

Two audiences use this repository, and the bot is designed with both in mind.

**For server members.** A set of friendly commands returns information about the owner and the community:
social links, PC specifications, game IDs, artwork, guides, a random life quote, a calculator, and a helper
that scans a Karuta job board. Registered shop customers can additionally check their own profile, purchase
history and referral progress.

**For staff and developers.** Staff get slash commands for moderation, publishing announcements, and granting
or removing server roles. Developers get a typed, folder-driven command loader: dropping a file into
`src/commands` registers a slash command automatically, and dropping one into `src/msgCommands` registers a
prefix command automatically. No central registry has to be edited.

Behind both sits a MySQL database and a message queue that keeps the bot inside Discord's rate limits even
when a few hundred people run a command at the same moment.

## Features

### Moderation and server management

- Ban and kick members from the server.
- Delete messages in bulk, either by time window (6 hours, 24 hours, 7 days, 10 days, everything) or by
  wiping an entire channel with `/mega-purge`, which also removes messages older than the 14-day Discord
  limit.
- Announce server changes and bot updates with formatted embeds.
- Log card and item donations for giveaways.
- Publish game item stock, out-of-stock notices, livestream codes, game codes and YouTube redeem codes.
- Export the entire permission matrix of every command to a spreadsheet for auditing.
- Export shop data to CSV for accounting or backups.

### Role assignment

Six staff roles can be granted and revoked without leaving Discord. Each role has a matching `set` and
`remove` command:

- Leaker
- Moderator
- Bot Tester
- Client
- Code Poster
- Shop Manager

### ItsMe Prince Shop

- Self-service registration: members create their own profile with `/register`.
- Profile lookup: `/profile` shows your own record, or another member's if you are staff.
- Admin panel: `/admin` manages registered users from inside Discord.
- Purchase logging: `/item-bought` records a sale and increments the buyer's counters, and `/purchase-done`
  sends the buyer a thank-you message.
- Referrals: `/referring` credits a referrer with referral tickets when a new customer is introduced.
- Leaderboard: `/shop-leaderboard` ranks buyers by shop activity.
- Data maintenance: `/modify-data` adjusts a field by a delta, `/update-data` overwrites a field outright,
  `/reset-data` zeroes a member's record, `/delete-user` removes it entirely.
- SPV score: a weighted figure derived from cash, referral tickets, purchases and successful referrals,
  clamped to the 0 to 200 range and shown on the profile.

### Utility and personal commands

Prefix commands cover owner information and a handful of small tools: artwork, avatar, device details,
game account IDs (Genshin Impact, Honkai Star Rail, Wuthering Waves, Zenless Zone Zero, BGMI), GitHub,
Instagram, X, YouTube channel and clips, Ko-fi, PayPal, UPI, WhatsApp, PC specifications, portfolio,
Discord server invite, Sofi bot guides, a Karuta job board scanner, a Karuta bits tracker, embed cleanup,
math evaluation and a random life quote.

## Slash command reference

Slash commands are registered globally to the application on startup and are therefore available in every
server the bot has joined.

### Moderation

| Command | Description |
| --- | --- |
| `/ban` | Bans a member from the server. |
| `/kick` | Kicks a member from the server. |
| `/purge` | Deletes messages in the current channel by time range. |
| `/mega-purge` | Deletes every message in the current channel, including messages older than 14 days. |

### Announcements and publishing

| Command | Description | Access |
| --- | --- | --- |
| `/bot-updates` | Posts a bot update embed. | Admin |
| `/server-updates` | Posts a server update embed. | Admin |
| `/shop-updates` | Posts a shop update embed. | Admin |
| `/new-redeems` | Announces new redeem codes. | Admin |
| `/new-highlight` | Posts a new highlight image. | Staff |
| `/donation-bot` | Logs a donation for a bot giveaway. | Staff |
| `/game-code` | Posts a game code embed. | Staff |
| `/game-livestream-codes` | Posts livestream codes for an ongoing event. | Staff |
| `/game-items-stock` | Posts an in-stock embed for a game item. | Staff |
| `/game-items-no-stock` | Posts an out-of-stock embed for a game item. | Staff |

### Role management

| Command | Description |
| --- | --- |
| `/set-mod` and `/remove-mod` | Grant or revoke the Moderator role. |
| `/set-leaker` and `/remove-leaker` | Grant or revoke the Leaker role. |
| `/set-bot-tester` and `/remove-bot-tester` | Grant or revoke the Bot Tester role. |
| `/set-client` and `/remove-client` | Grant or revoke the Client role. |
| `/set-code-poster-role` and `/remove-code-poster-role` | Grant or revoke the Code Poster role. |
| `/set-shop-manager-role` and `/remove-shop-manager-role` | Grant or revoke the Shop Manager role. |

### Shop

| Command | Description | Access |
| --- | --- | --- |
| `/register` | Registers your ItsMe Prince Shop profile. | Member |
| `/profile` | Shows your own profile, or another member's. | Member |
| `/shop-leaderboard` | Shows the buyer leaderboard. | Member |
| `/admin` | Manages registered users. | Admin |
| `/register-user` | Registers a member in the database. | Staff |
| `/delete-user` | Deletes a member from the database. | Staff |
| `/item-bought` | Logs an item purchase for a member. | Staff |
| `/purchase-done` | Sends a thank-you message to a buyer. | Staff |
| `/referring` | Processes a referral between two members. | Staff |
| `/modify-data` | Adjusts a data field by a relative amount. | Staff |
| `/update-data` | Overwrites a data field. | Staff |
| `/reset-data` | Resets a member's data to zero. | Staff |

### Administration

| Command | Description | Access |
| --- | --- | --- |
| `/export` | Exports database rows to a CSV file. | Admin |
| `/export-commands` | Exports the command permission matrix to a spreadsheet. | Admin |
| `/help` | Lists the available commands. | Everyone |
| `/ping` | Reports round-trip latency. | Everyone |

## Prefix command reference

Prefix commands are triggered by the literal text `.?` followed by the command name. They are read from
ordinary messages, so they work in any channel the bot can read, including replies.

| Trigger | Description |
| --- | --- |
| `.?help` | Standard help menu. |
| `.?help-admin` or `.?admin` | Admin help menu. |
| `.?help-force` | Prints the full command list without filtering. |
| `.?artwork` | Sends the bot's artwork. |
| `.?av` or `.?avatar` | Shows your avatar, or the mentioned member's. |
| `.?prince-kun` or `.?bot` | About the bot. |
| `.?device` or `.?mobile` | The owner's current device. |
| `.?pcspecs`, `.?specs`, `.?pc` and spelling aliases | The owner's PC specifications. |
| `.?gi`, `.?hsr`, `.?wuwa`, `.?zzz`, `.?bgmi` and full-name aliases | In-game account IDs per game. |
| `.?discord` or `.?dc` | Invite to the official Discord server. |
| `.?github` | GitHub profile and repositories. |
| `.?instagram` or `.?insta` | Instagram profile. |
| `.?x` or `.?twitter` | X profile. |
| `.?youtube` or `.?yt` | YouTube channel. |
| `.?youtubeclips`, `.?ytclips`, `.?clips` | YouTube clips and highlights. |
| `.?kofi` | Ko-fi support page. |
| `.?paypal` | PayPal details. |
| `.?upi` | UPI details. |
| `.?whatsapp` | WhatsApp channel and contact. |
| `.?portfolio` | Personal portfolio website. |
| `.?sofi`, `.?sofi-guide` and aliases | Sofi bot guides. |
| `.?scan` or `.?work` | Scans a replied Karuta job board and reports healthy and injured cards. |
| `.?bits` | Tracks Karuta bits for a replied card. Sessions expire after ten minutes. |
| `.?delete` | Deletes a tracked bot embed when replied to. Restricted to Karuta, Sofi, Mazoku and Lumina. |
| `.?math` | Evaluates a mathematical expression. |
| `.?life` | Shows a random life quote. |
| `.?shoprules` and aliases | ItsMe Prince Shop rules. |
| `.?profile` | Shop profile as a prefix command. |
| `.?register` | Shop registration as a prefix command. |

## Message queue and rate limiting

Every outgoing message is routed through a single queue instead of being sent directly. This exists because
Discord rate limits are per channel and per route: a burst of two hundred members running the same command
at the same instant would otherwise trip the limit, and repeated violations can get a bot banned.

The queue enforces the following budget:

- Five messages per channel in any five-second window.
- Twenty-five messages per second across the whole bot.
- At most four sends in flight at once.

On top of the budget it provides:

- **Priorities.** Interactive replies and edits run at high priority, announcements at normal priority, and
  bulk posting at low priority, so a large announcement never delays someone waiting on a reply.
- **Fair scheduling.** Each channel has its own queue, so a busy channel cannot starve a quiet one. A job
  that has waited more than thirty seconds is promoted ahead of the rest.
- **Retries with backoff.** A 429 response is retried after the `retryAfter` hint and cools down that
  channel's bucket. Transient 5xx and network errors retry with exponential backoff. Permission errors such
  as a missing role are not retried, because retrying cannot fix them.
- **Automatic deferral.** Interaction replies that cannot be answered inside Discord's three-second window
  are deferred at 1.8 seconds and answered through `editReply` instead, so the user never sees an
  acknowledgement failure.
- **Nested safety.** A message send that happens inside another send is detected and never deadlocks.

The queue is installed once at startup by `installMessageQueue()`, which patches the `send`, `reply`,
`editReply` and `followUp` methods on the relevant discord.js classes. No command code has to change, and
new commands are covered automatically. Direct messages are queued under the DM channel id, so each
conversation gets its own bucket.

## Tech stack

| Area | Choice |
| --- | --- |
| Language | TypeScript 5.9, compiled to CommonJS targeting ES2022 |
| Runtime | Node.js |
| Discord library | discord.js 14 |
| Database | MySQL through `mysql2/promise`, TLS enabled automatically for production, schema managed by timestamped SQL migrations, timestamps stored in UTC |
| Images | `canvas` for generated artwork |
| Maths | `mathjs` for the calculator command |
| Time | Native `Intl.DateTimeFormat`, pinned to `Asia/Kolkata`; no date library is installed |
| Configuration | `dotenv` |
| Files | `fs-extra` |
| Console output | `chalk` |
| Development | `tsx` for watch-mode execution |

Spreadsheet export is implemented in `src/utility/export/xlsx.ts` without a third-party dependency. It
writes the Open XML parts and the ZIP container by hand, which keeps the install small and avoids a large
office-format library in the dependency tree.

Timestamps are handled the same way. `src/utility/time/datetime.ts` wraps `Intl.DateTimeFormat` for the
`DD MMM YYYY, hh:mm A` rendering and uses the ISO string for the `DATETIME` value, so no date library is
installed either.

## Project structure

```text
prince-kun-discord-bot/
|-- src/
|   |-- commands/                      Slash commands: moderation, announcements, roles
|   |-- itsmeprinceshop/               Slash commands for the shop backend
|   |-- msgCommands/                   Prefix commands
|   |-- itsmeprinceshopMsgCommands/    Prefix commands for the shop
|   |-- modals/                        Discord modal definitions
|   |-- types/                         Shared TypeScript types
|   |-- public/                        Static assets copied into the build
|   |-- utility/
|   |   |-- commands/                  Help menu content and rule text
|   |   |-- embeds/                    Reusable embed builders
|   |   |-- export/                    XLSX writer used by /export-commands
|   |   |-- loggers/                   Console and channel logging
|   |   |-- queue/                     Rate-limited message delivery
|   |   |-- spv/                       SPV score calculation
|   |   |-- time/                      UTC storage, Asia/Kolkata rendering
|   |   `-- uuid/                      Fixed IDs, colours and emote maps
|   |-- services/
|   |   `-- database/
|   |       |-- index.ts               Pool, schema bootstrap and startup sequence
|   |       |-- migrationRunner.ts     Discovers and applies pending .sql files
|   |       |-- sql.ts                 Ad-hoc query helper
|   |       `-- migrations/
|   |           `-- 20261204172148087_initial_schema.sql
|   |-- commandHandler.ts              Loads every slash command
|   |-- msgCommandHandler.ts           Loads every prefix command
|   |-- itsmeprinceshopCommandHandler.ts  Loads shop slash commands
|   |-- deployCommands.ts              Registers slash commands with Discord
|   `-- index.ts                       Entry point
|-- copyAssets.ts                      Copies src/public and the migrations into dist after a build
|-- Guidelines.md                      Checklist for adding a command
|-- tsconfig.json
`-- package.json
```

## Getting started

### Prerequisites

- Node.js 20 or newer. The project is developed on Node 22.
- npm 9 or newer.
- A MySQL server, either local or hosted. Production is written against TiDB Cloud, which requires TLS.
- Build tools for `canvas` if a prebuilt binary is not available for your platform.

### Installation

```bash
git clone https://github.com/itsmeprinceyt/prince-kun-discord-bot.git
cd prince-kun-discord-bot
npm install
```

### Configuration

Create a `.env` file in the project root. Every value is read at startup.

| Variable | Required | Description |
| --- | --- | --- |
| `DISCORD_BOT_TOKEN` | Yes | Bot token from the Discord developer portal. |
| `CLIENT_ID` | Yes | Application ID, used when registering slash commands. |
| `USE_PRODUCTION_DB` | No | The literal string `true` selects the production credentials. Anything else uses the local set. Defaults to local. |
| `LOCAL_DB_HOST` | Local | Host of the local database. |
| `LOCAL_DB_PORT` | Local | Port of the local database. |
| `LOCAL_DB_USER` | Local | User for the local database. |
| `LOCAL_DB_PASS` | Local | Password for the local database. |
| `LOCAL_DB_NAME` | Local | Schema name. Created automatically if it does not exist. |
| `PRODUCTION_DB_HOST` | Production | Host of the production database. |
| `PRODUCTION_DB_PORT` | Production | Port of the production database. |
| `PRODUCTION_DB_USER` | Production | User for the production database. |
| `PRODUCTION_DB_PASS` | Production | Password for the production database. |
| `PRODUCTION_DB_NAME` | Production | Schema name for production. |

Never commit `.env`. The repository ships a `.gitignore` that already excludes it.

### Running

```bash
npm run dev      # watch mode, restarts on every change
npm run build    # compile TypeScript and copy static assets
npm start        # build, then run the compiled output
```

On first connection the bot creates the schema if it is missing, applies any pending migration, then logs in
and registers its slash commands.

### Editor setup

The repository ships `.vscode/settings.json`, which points VS Code at the TypeScript version installed in
`node_modules` rather than the one bundled with the editor. Keeping the two in step means the Problems panel
reports exactly what `npm run build` reports. Accept the prompt the first time the folder is opened, or run
"TypeScript: Select TypeScript Version" and choose "Use Workspace Version".

## Database

Data lives in one schema, selected by `USE_PRODUCTION_DB`. On startup the bot creates the schema if it is
missing, opens the connection pool, and then brings the schema up to date by running migrations.

### Schema

A single `users` table backs the shop. It is created by the baseline migration.

| Column | Type | Meaning |
| --- | --- | --- |
| `user_id` | `VARCHAR(20)` primary key | Discord user id. |
| `pp_cash` | `INT` default `0` | Shop cash balance. |
| `refer_tickets` | `INT` default `0` | Referral tickets earned. |
| `total_purchases` | `INT` default `0` | Number of logged purchases. |
| `registration_date` | `DATETIME` | Moment the member registered, stored in UTC. |
| `total_referred` | `INT` default `0` | Members successfully referred. |
| `spv` | `DECIMAL(3,1)` default `0.0` | Derived score used for ranking. |

`registration_date` holds UTC, not the time on the machine running the bot. Every screen that shows it,
the profile embed, the admin panel and the prefix profile, converts to `Asia/Kolkata` before formatting, so
one row reads correctly regardless of where the process runs. The baseline migration defines the column as
`DATETIME`, and the two migrations after it widen the older `DATE` column and stamp rows that had no date
with the moment the migration ran, because the real moment was never recorded.

SPV is computed from the four counters as a weighted sum and clamped between 0 and 200:

```text
spv = (pp_cash * 0.2) + (refer_tickets * 0.1) + (total_purchases * 0.05) + (total_referred * 0.08)
```

### Migrations

The schema is not built by hand or by a table builder at startup. It is defined by the timestamped SQL files in
`src/services/database/migrations`, and `migrationRunner.ts` applies whatever is missing.

On every start the runner:

1. Ensures the `schema_migrations` table exists.
2. Reads every `.sql` file and orders it by the timestamp prefix in its name.
3. Compares those versions against the ones already recorded.
4. Executes each pending file, one whole file at a time, then records it.

Applied files are never executed twice. Before a file runs it is split into single statements, so a plain
multi-statement script works and a semicolon inside a string or a comment does not end a statement.

The book-keeping table looks like this:

| Column | Type | Meaning |
| --- | --- | --- |
| `version` | `VARCHAR(191)` primary key | File name without the `.sql` extension. |
| `checksum` | `CHAR(64)` | SHA-256 of the file at the moment it was applied. |
| `applied_at` | `TIMESTAMP` | When the file was applied. |

Working rules:

- Never edit a file that has already run. The runner compares checksums on startup and warns when an applied
  file has changed, but it will not re-run it. Add a new file instead.
- Name a new file after the UTC moment you wrote it, `YYYYMMDDHHmmssSSS_short_description.sql`. Ordering is
  by the leading digits, then alphabetically, so a later timestamp always runs later.
- A file that fails is not recorded, so it is retried on the next start. MySQL commits DDL immediately and
  cannot roll it back, so prefer statements that are safe to run twice.
- Two bot processes cannot migrate at the same time. The runner takes an advisory lock and gives up waiting
  after 30 seconds.
- The migrations folder is copied into `dist/` by `copyAssets.ts`, which is why `npm run build` has to run
  before `node dist/src/index.js`.

Adding a migration:

```sql
-- 20261204172600000_add_discord_username.sql
ALTER TABLE users ADD COLUMN discord_username VARCHAR(32) NULL;
```

## Available scripts

| Script | Command | Description |
| --- | --- | --- |
| `dev` | `tsx watch src/index.ts` | Runs the source directly and restarts on change. |
| `build` | `tsc && node dist/copyAssets.js` | Compiles to `dist/`, then copies `src/public` next to the output. |
| `start` | `npm run build && node dist/src/index.js` | Builds, then runs the compiled entry point. |
| `sql` | `node dist/src/services/database/sql.js` | Runs the ad-hoc SQL helper against the configured database. Build first. |

## Adding a new command

Commands are discovered from the filesystem, so no registry needs updating.

**Slash command**

1. Add a file under `src/commands/` that default-exports an object with a `data` builder and an
   `execute` function.
2. Fill in `setName` and `setDescription`. The description is what members see in the Discord picker.
3. Restart the bot. The handler loads the file and `deployCommands.ts` registers it globally.

**Prefix command**

1. Add a file under `src/msgCommands/`, or `src/itsmeprinceshopMsgCommands/` for shop features.
2. Default-export an object with a `triggers` array and an `execute` function. Every string in `triggers`
   is a full trigger, including the `.?` prefix.
3. Reply through `message.reply`. The queue handles delivery and rate limiting.

Before opening a pull request, check `Guidelines.md`. In short: decide who may run the command, then add it
to the help menus in `src/utility/commands/help/help-commands.ts` and
`src/utility/commands/help/help-command-admin.ts`, and to the permission export source used by
`/export-commands`.

## Contributing

1. Fork the repository and create a branch: `git checkout -b feature/your-feature-name`.
2. Keep commits focused and write a clear message with a short description of the change.
3. Make sure `npx tsc --noEmit` passes before pushing.
4. Push your branch and open a pull request describing what changed and why.

## License

No license file is included in this repository. Contact the maintainer before redistributing the code or
hosting your own instance.
