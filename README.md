<p align="center"><img src=".github/readme/hero.webp" width="100%" alt="The part nobody sees. The server behind BisTech EMS."></p>

<p align="center"><b>It keeps the hours, the tickets and the secrets.</b><br>
NestJS, Prisma and PostgreSQL. Looking for the app itself? <a href="https://github.com/Bistech-io/bistech_ems">It's over here</a>.</p>

## What it takes care of

- **Who you are.** Login with HttpOnly cookies, Argon2id passwords, refresh tokens that rotate, lockout after wrong tries, and a one-time code to reset a password.
- **What you may see.** Roles and scoped permissions. Ask for a private record that isn't yours and the answer is `404`, as if it never existed.
- **When you came.** Check-in and check-out in the office's own timezone, with late minutes, weekends and an optional list of office IP addresses.
- **What you're doing.** Projects, phases, tickets that wait for each other, checklists, comments, reviews, handover and history.
- **What's for lunch.** One food menu per day. Past menus are cleared when the next one is announced.
- **Who should know.** Notifications, reminders and a daily email digest for those who want one.

## Who may touch a ticket

| You are | Read | Change |
|---|---|---|
| **Employee** | Your department's tickets, and any you're on | The ones you're on or created, and every ticket in a project you created |
| **Department head** | Your department's tickets | Your department's tickets |
| **Super Admin** | Everything | Everything |
| **Guest** | View only | Nothing |

Everyone can see the outline of every ticket on the board. The rule lives in one file: [`ticket-scope.ts`](src/tasks/ticket-scope.ts).

## Run it

You need **Node.js 22** and **PostgreSQL 15** or newer.

```bash
git clone https://github.com/Bistech-io/bistech_ems_server.git
cd bistech_ems_server
npm install
cp .env.example .env
```

Fill in the two database addresses and `JWT_SECRET` in `.env`. Then:

```bash
npm run prisma:migrate
npm run seed:dev
npm run start:dev
```

It answers at `http://localhost:4000/api/v1`.

> `seed:dev` adds demo accounts, so use it only on your own database.

<details>
<summary><b>Setting up a real one</b></summary>
<br>

```bash
npm run prisma:migrate:deploy
BOOTSTRAP_ADMIN_EMAIL="admin@yourcompany.com" BOOTSTRAP_ADMIN_PASSWORD="YourStrongPassword#123" npm run seed:prod
```

This adds the permissions, the system roles, the organization and the first Super Admin. Set `CRON_SECRET` too, or the daily reminders and digest emails won't be sent.

After that, migrations run by themselves: a merge to `dev` updates the dev database, and a merge to `main` updates production.

</details>

<details>
<summary><b>Commands</b></summary>
<br>

| Command | What it does |
|---|---|
| `npm run start:dev` | Starts the server and restarts it on every change |
| `npm run build` | Builds it |
| `npm run start:prod` | Runs the build |
| `npm run lint` | Checks the code |
| `npm test` | Runs the tests |
| `npm run test:e2e` | Runs the end-to-end tests |
| `npm run prisma:migrate` | Makes and applies a migration on your own database |
| `npm run prisma:studio` | Opens the database in your browser |
| `npm run smoke:api -- --target dev` | Checks a live server: `local`, `dev`, `prod` or `web-prod` |

</details>

<details>
<summary><b>The API, folder by folder</b></summary>
<br>

Everything sits under `/api/v1`.

| Path | What's there |
|---|---|
| `/auth` | Login, refresh, logout, password reset |
| `/organization`, `/departments`, `/designations`, `/teams` | How the company is set up |
| `/users`, `/roles`, `/permissions` | Accounts and access |
| `/employees` | Directory and profiles |
| `/attendance` | Check-in, check-out, calendars |
| `/projects` | Projects, JSON import and export, handover, history |
| `/tasks`, `/task-assignments`, `/task-submissions` | Board, Kanban, tickets, reviews |
| `/feedback` | Notices and opinions on the public board |
| `/food-menus` | Lunch |
| `/remote-workspace` | Desks, looks, notes and statuses |
| `/notifications` | Inbox, preferences and the daily job |
| `/dashboard` | The numbers on the first page |

A good answer is `{ success, message, data, meta }`. A bad one is `{ success: false, error: { code, message }, requestId }`.

</details>

<details>
<summary><b>Where things are</b></summary>
<br>

```text
src/       one folder per part of the API
prisma/    the database schema and its migrations
test/      end-to-end tests
scripts/   checks for a live server
api/       the entry point on Vercel
docs/      product and technical documents
```

</details>

## Working on it

Branch from `dev`, and start the name with your own: `saadferozee/feat/…`, `ashik/fix/…`. Open the pull request to `dev`. Never edit a migration that has already been merged. The full rules are in [AGENTS.md](AGENTS.md), and the thinking behind it all is in [docs](docs).

<p align="center">Built by the <b>BisTech</b> engineering team</p>
