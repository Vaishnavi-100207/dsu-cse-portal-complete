# DSU CSE Department Portal — Complete Project

A full-stack portal: **Node.js + Express** backend, **SQLite** database, and a responsive **HTML / CSS / JavaScript** frontend (no build step).

## What each role can do

| | Student | Faculty | Admin |
|---|---|---|---|
| Sign in with an authorized account | ✔ | ✔ | ✔ |
| View approved events, guests and approved photographs | ✔ | ✔ | ✔ |
| **Upload certificates** (PDF / JPG / PNG / WEBP, 8 MB) | ✔ (needs admin approval) | – | – |
| See their own certificates and review status | ✔ | – | – |
| View student certificates | – | approved ones only | all |
| **Propose events** | – | ✔ (needs admin approval) | ✔ (approved instantly) |
| **Add guest details to events** (name, designation, organization, bio) | – | ✔ | ✔ |
| Mark an event **completed** (only on/after its date) | – | ✔ | ✔ |
| **Upload event photographs** (only after the event is completed) | – | ✔ (needs admin approval) | ✔ (approved instantly) |
| Submit achievements | ✔ (needs approval) | ✔ (needs approval) | ✔ |
| **Approve / reject** events, certificates, photographs, achievements (with an optional note) | – | – | ✔ |
| **Manage users**: create accounts, change roles, switch access on/off | – | – | ✔ |

### The approval workflow

```
Student uploads certificate ─▶ pending ─▶ admin approves/rejects ─▶ student sees status (+ admin's note)
Faculty proposes event      ─▶ pending ─▶ admin approves ─▶ visible to students
Event date arrives          ─▶ faculty marks event "completed"
Faculty uploads photographs ─▶ pending ─▶ admin approves ─▶ visible to students
```

Rules are enforced **on the server** (`records.js`), not just hidden in the interface.

## Requirements

- Node.js **22.13 or newer** (the portal uses Node's built-in `node:sqlite`, so there is nothing to compile)
- npm

## Setup (first time)

1. Extract the ZIP and open a terminal **inside** the `dsu-cse-portal-complete` folder (the one that contains `package.json`).
2. Install packages:
   ```bash
   npm install
   ```
3. Create your settings file. The file must be named exactly **`.env`** (with the leading dot, no `.txt`):
   ```bash
   copy .env.example .env      # Windows
   cp .env.example .env        # Mac / Linux
   ```
4. Generate a session secret and paste it after `SESSION_SECRET=` in `.env`:
   ```bash
   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
   ```
5. Create at least one admin account (repeat for each user — passwords are typed hidden):
   ```bash
   npm run add-user
   ```
   Enter the email, a role (`student`, `faculty` or `admin`) and a password of at least 8 characters. Once an admin exists, further accounts can also be created from the **Users** tab in the portal.
6. Start the portal:
   ```bash
   npm start
   ```
7. Open <http://localhost:3000>.

## Upgrading from the previous version of this project

1. Stop the server (Ctrl+C).
2. Copy **`.env`**, **`users.json`** and (if you want to keep your data) **`portal.db`, `portal.db-wal`, `portal.db-shm`** and the **`uploads/`** folder from your old folder into the new one.
3. Run `npm install`, then `npm start`.

The database upgrades itself on start-up: new columns are added and everything that already existed is marked **approved**, so no old events or certificates disappear. Only items created from now on go through approval.

## Troubleshooting

| Message | Meaning and fix |
|---|---|
| `Set SESSION_SECRET in .env to a random value of at least 32 characters.` | `.env` is missing, in the wrong folder, or the secret is empty/short. Follow setup steps 3–4, then restart. |
| `Unknown command: "sart"` | Typo — the command is `npm start`. |
| `gyp ERR!` / `better-sqlite3` build errors | You have an older package version. Delete `node_modules` and `package-lock.json`, use this version of `package.json` (it no longer needs `better-sqlite3`) and run `npm install` again. |
| `ExperimentalWarning: SQLite is an experimental feature` | Harmless notice from Node on some versions. |
| Too many login attempts | The login limiter allows 10 attempts per 15 minutes. Wait, or restart the server in development. |
| Logged out after every restart | Expected: sessions live in memory (see *Security notes*). |

## Upload limits and accepted files

- Certificates: **1 file per upload**, max 8 MB, PDF / JPG / PNG / WEBP, up to 50 per student.
- Event photographs: **up to 8 files per upload**, max 8 MB each, JPG / PNG / WEBP only.
- Files are checked by their real contents (file signature), not only by the name or the type the browser reports.

## Project structure

```text
dsu-cse-portal-complete/
├── public/
│   ├── index.html        page shell, login screen, dialogs
│   ├── styles.css        responsive styling
│   └── app.js            the whole frontend (role-based views)
├── scripts/
│   └── add-user.js       command-line tool to create/update accounts
├── uploads/              created files live here (never served directly)
│   └── .gitkeep
├── admin.js              admin-only API: manage users and roles
├── records.js            main API + database schema and upgrades
├── server.js             Express app, sessions, login, security headers
├── users.js              reads/writes users.json
├── package.json
├── package-lock.json
├── .env.example          copy to .env and fill in
├── .gitignore
├── PROJECT_CHAT_SUMMARY.md
└── README.md
```

## Database (SQLite, `portal.db`, created automatically)

| Table | Purpose |
|---|---|
| `events` | title, date, location, description, `status` (pending/approved/rejected), `completed`, who created/reviewed it |
| `event_guests` | guest name, designation, organization, bio, who added them |
| `event_photos` | stored file name, MIME type, caption, uploader, approval `status` |
| `certificates` | owner, title, issuer, stored file name, approval `status`, admin note |
| `achievements` | title, description, owner, approval `status`, admin note |

User accounts are **not** in the database: they live in `users.json` (`email`, `role`, `active`, bcrypt `passwordHash`).

## API summary (all under `/api`, login required)

| Method & path | Who |
|---|---|
| `POST /login`, `POST /logout`, `GET /me` | everyone |
| `GET /events` | everyone (results depend on role) |
| `POST /events` | faculty, admin |
| `PATCH /events/:id/review` | admin |
| `PATCH /events/:id/complete` | faculty, admin |
| `DELETE /events/:id` | admin (faculty: own, not yet approved) |
| `POST /events/:id/guests`, `DELETE /guests/:id` | faculty, admin |
| `POST /events/:id/photos` | faculty, admin (event approved **and** completed) |
| `GET /photos/:id`, `GET /photos/pending`, `PATCH /photos/:id/review`, `DELETE /photos/:id` | see rules above |
| `GET/POST /certificates`, `GET /certificates/:id/download`, `PATCH …/review`, `DELETE …` | student uploads; admin reviews |
| `GET/POST /achievements`, `PATCH …/review`, `DELETE …` | everyone submits; admin reviews |
| `GET /summary` | everyone (numbers depend on role) |
| `GET/POST /admin/users`, `PATCH /admin/users/:email` | admin |

## Security notes

- Passwords are stored only as bcrypt hashes. Login is rate-limited, unknown emails take as long to reject as wrong passwords, and the session ID changes at login.
- The role is re-checked from `users.json` on **every** request, so switching a user off or changing their role takes effect immediately.
- Uploads are stored outside `public/` and served only through login-protected routes with access checks. Students can only reach their own certificates.
- The frontend never uses `innerHTML`, and a Content-Security-Policy blocks inline scripts.
- **Never publish or share `.env`, `users.json`, `portal.db` or `uploads/`.** Use a fresh random `SESSION_SECRET` — never a phrase you can remember or that appears in an example file.
- Production: use HTTPS, set `NODE_ENV=production` (and `TRUST_PROXY=1` behind a proxy). The default session store is **in memory** (fine for development; for production use a persistent session store). Back up `portal.db` and `uploads/` together.
- Before real use, add malware scanning for uploads and get an IT/security review — this is a functional starter portal, not an official DSU deployment. Decide privacy and retention rules before storing student certificates and guest information.
