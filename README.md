<p align="center"><img src=".github/readme/hero.webp" width="100%" alt="The server behind BisTech EMS. Secure API for attendance, projects and people."></p>

<p align="center"><b>The API of the BisTech Employee Management System.</b><br>
NestJS, Prisma and PostgreSQL. The web client is maintained in <a href="https://github.com/Bistech-io/bistech_ems">bistech_ems</a>.</p>

## Capabilities

| Area | Description |
|---|---|
| **Authentication** | HttpOnly cookies, Argon2id password hashing, rotating refresh tokens, account lockout and password reset by one-time code |
| **Authorization** | Roles and scoped permissions. Requests for private records outside a caller's scope return `404` |
| **Attendance** | Check-in and check-out in the organization's timezone, late calculation, weekends and an optional office IP list |
| **Projects** | Projects, phases, tickets with dependencies, checklists, comments, reviews, handover and history |
| **Food menu** | One menu per day. Past menus are removed when a new one is announced |
| **Notifications** | In-app notifications, reminders and an optional daily email digest |

## Ticket access

| Role | Read | Change |
|---|---|---|
| **Super Admin** | All tickets | All tickets |
| **Department Head** | All tickets of the department | All tickets of the department |
| **Employee** | All tickets of the department, and any assigned to them | Tickets assigned to or created by them, and all tickets of projects they created |
| **Guest** | View only | None |

The board shows the outline of every ticket to all users. The rules are defined in one file: [`ticket-scope.ts`](src/tasks/ticket-scope.ts).

## Getting started

**Requirements:** Node.js 22 and PostgreSQL 15 or newer.

```bash
git clone https://github.com/Bistech-io/bistech_ems_server.git
cd bistech_ems_server
npm install
cp .env.example .env
```

Set the two database addresses and `JWT_SECRET` in `.env`, then run:

```bash
npm run prisma:migrate
npm run seed:dev
npm run start:dev
```

The API is available at `http://localhost:4000/api/v1`.

> `seed:dev` creates demonstration accounts. Use it only on a local database.

<details>
<summary><b>Production setup</b></summary>
<br>

```bash
npm run prisma:migrate:deploy
BOOTSTRAP_ADMIN_EMAIL="admin@yourcompany.com" BOOTSTRAP_ADMIN_PASSWORD="YourStrongPassword#123" npm run seed:prod
```

This creates the permissions, system roles, organization and first Super Admin. `CRON_SECRET` is also required for daily reminders and digest emails.

Later migrations are applied automatically: a merge to `dev` updates the development database, and a merge to `main` updates production.

</details>

<details>
<summary><b>Commands</b></summary>
<br>

| Command | Description |
|---|---|
| `npm run start:dev` | Start the server in watch mode |
| `npm run build` | Create a production build |
| `npm run start:prod` | Run the production build |
| `npm run lint` | Run the linter |
| `npm test` | Run unit tests |
| `npm run test:e2e` | Run end-to-end tests |
| `npm run prisma:migrate` | Create and apply a migration on a local database |
| `npm run prisma:studio` | Open the database in the browser |
| `npm run smoke:api -- --target dev` | Check a running server: `local`, `dev`, `prod` or `web-prod` |

</details>

<details>
<summary><b>API reference</b></summary>
<br>

All routes are under `/api/v1`.

| Path | Description |
|---|---|
| `/auth` | Login, refresh, logout, password reset |
| `/organization`, `/departments`, `/designations`, `/teams` | Organization structure |
| `/users`, `/roles`, `/permissions` | Accounts and access |
| `/employees` | Directory and profiles |
| `/attendance` | Check-in, check-out, calendars |
| `/projects` | Projects, JSON import and export, handover, history |
| `/tasks`, `/task-assignments`, `/task-submissions` | Board, Kanban, tickets, reviews |
| `/feedback` | Notices and opinions on the public board |
| `/food-menus` | Daily food menu |
| `/remote-workspace` | Desks, avatars, notes and statuses |
| `/notifications` | Inbox, preferences and the daily job |
| `/dashboard` | Dashboard summaries |

Successful responses use `{ success, message, data, meta }`. Errors use `{ success: false, error: { code, message }, requestId }`.

</details>

<details>
<summary><b>Project structure</b></summary>
<br>

```text
src/       one module per API area
prisma/    the database schema and its migrations
test/      end-to-end tests
scripts/   checks for a live server
api/       the entry point on Vercel
docs/      product and technical documents
```

</details>

## Contributing

Create a branch from `dev` named `<owner>/<type>/<description>`, for example `saadferozee/feat/leave-requests`, and open a pull request to `dev`. Never edit a migration that has already been merged. See [AGENTS.md](AGENTS.md) for the full guidelines and [docs](docs) for the specifications.

<p align="center">Maintained by the <b>BisTech</b> engineering team</p>
