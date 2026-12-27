# SRM Medical Store

A local inventory and stock management application using Node.js, Express, SQLite and a browser UI. All application data and assets are stored locally. The server accepts loopback connections only.

## Start

Use Node.js 18.17 or newer. Install the dependencies if they are not already present, then start the server.

```bash
npm ci
npm start
```

Open `http://127.0.0.1:3000`. On first launch, create the administrator in the browser. Passwords must contain at least 10 characters, including a letter and a number. Administrators can create local accounts and reset passwords under Settings > Users. A reset signs the user out of existing sessions.

The `start.command` launcher starts the server when dependencies are installed. Dependency installation may require access to a package cache or registry. Once installed, the app runs without an external service.

## Configuration

Copy `.env.example` to `.env` to override defaults. Keep `.env` private.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Loopback address only |
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `data/srm.db` | SQLite database |
| `BACKUP_DIR` | `data/backups` | Local backup directory |
| `DATA_DIR` | Database directory | Location of the generated session secret |
| `SESSION_SECRET` | Generated in `data/session-secret` | Local secret configuration |
| `SESSION_TTL_HOURS` | `12` | Session lifetime |
| `BCRYPT_ROUNDS` | `12` | Password hashing cost |
| `BACKUP_ENABLED` | `true` | Enable the in-process daily scheduler |
| `BACKUP_TIME` | `23:30` | Default daily local time |
| `BACKUP_RETENTION` | `30` | Default retention in days |

Relative paths resolve from the project root. Keep database files, backups and secrets private. The SQLite database contains account and session information. Backups are not encrypted by the app.

## Scripts

```bash
npm run bench                  # isolated temporary server and database
npm run vendor                 # copy installed UI assets locally
npm run setup:admin            # create the first administrator from the terminal
npm run import:csv -- items.csv # import items into the configured database
npm run restore:backup -- <backup-id-or-file>
```

CSV imports accept `EDP_No`, `Item_Name`, `Category`, `Unit`, `Opening_Stock` and `Alert_Qty`, or their camel-case equivalents. Existing EDP numbers are skipped. Imports write to the configured database, so check `DB_PATH` before running them.

## Backups and restore

Administrators can create and download verified SQLite snapshots under Settings > Database & backup. The daily scheduler runs while the server is running and enabled. Its time and retention can be changed in that settings tab. Retention applies only to verified scheduled backups created by this version. Manual and pre-existing backups are preserved.

**Stop the server before restoring.** The restore command verifies the input, saves a pre-restore copy of the current database in the backup directory, and replaces the configured database. Start the server again after restoring. Keep an independent copy of important backups and the local configuration.

## Access and inventory

- Admins manage accounts, settings, backups and audit logs.
- Store Users view inventory and reports, record transactions and manage stock alerts.
- Viewers have read-only access to inventory and reports.

Available stock is opening stock plus receipts minus issues. The UI calls the local `/api/invoke` endpoint. Selected read-only REST endpoints are also available under `/api`.

## Troubleshooting

- Check that the server is running and open its loopback address. `/api/health` reports database health.
- If sign-in is temporarily locked, wait for the configured lockout period.
- If UI assets are missing, run `npm run vendor` with dependencies installed.
