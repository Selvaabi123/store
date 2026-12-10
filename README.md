# SRM MEDICAL STORE — Inventory & Stock Management System

A complete medical-store inventory system built with **HTML/CSS/JavaScript on Google Apps Script**, backed by **Google Sheets**, with Google sign-in, role-based access, transaction-safe stock movement, low-stock alerts, seven reports, backups and an audit trail.

---

## 1. Files in this project

| File | Purpose |
| --- | --- |
| `Code.gs` | Backend: Sheets setup, auth/RBAC, stock engine, all CRUD, alerts, reports, dashboard, users, settings, backup, audit, `doGet()` |
| `INDEX.html` | App shell: boot screen, sidebar, topbar, modal/toast/loading roots, includes CSS + JavaScript |
| `CSS.html` | Design system and all component styles (light/dark, responsive, print) |
| `JavaScript.html` | Frontend application: routing, components, every module, reports, alerts, settings |
| `appsscript.json` | Apps Script manifest: V8 runtime, `Asia/Kolkata`, web-app access/scopes |
| `README.md` | This guide |

> Keep the file names exactly as shown (`Code.gs` is the script file; the others are **HTML** files in the Apps Script editor). The Windows filesystem is case-insensitive, but Apps Script file names are referenced by `include('CSS')` and `include('JavaScript')`.

---

## 2. First-time setup

1. Create a new **Google Sheet** (this becomes the database).
2. In the Sheet, open **Extensions → Apps Script**.
3. Delete the default `Code.gs` content and paste this project's **`Code.gs`**.
4. Add three **HTML** files with these exact names and paste the matching content:
   - `INDEX.html`
   - `CSS.html`
   - `JavaScript.html`
5. Update the manifest: **Project Settings → “Show appsscript.json manifest file”**, then replace its contents with this project's **`appsscript.json`**.
6. Save the project.
7. **Deploy → New deployment → Web app**:
   - **Execute as:** *Me* (the deploying account)
   - **Who has access:** *Anyone with a Google account* / your Workspace domain (`USER_ACCESSING`)
8. Authorize the requested scopes (Sheets, Drive, triggers, email identity) on first run.
9. Open the **Web app URL**.

No manual sheet creation is required. On the first open, the app creates every sheet and computes initial stock.

### First-run administrator bootstrap

- If the `Users` sheet is empty and `ALLOW_AUTO_BOOTSTRAP` is enabled (default), the **first Google account that opens the app becomes an active Administrator**.
- Add the rest of the team in **Settings → Users & roles**. Once users exist, create at least one more Administrator before changing the bootstrap account.
- The system always refuses to remove the last active Administrator or your own Administrator access.

---

## 3. Roles

| Role | Access |
| --- | --- |
| **Admin** | Everything: masters, transactions, alerts, reports, users, settings, backup/repair, audit |
| **Store User** | Create/edit purchase indents and material received/issues, raise and adjust alerts, view reports and masters |
| **Viewer** | Read-only: dashboards, stock, ledgers, reports, alerts (no writes) |

Authorization is enforced in `Code.gs` for every API call — hiding a button in the UI is not the security boundary.

---

## 4. Modules

- **Dashboard** — live KPIs, monthly transaction trend, department activity, stock distribution, most-issued items, recent activity; date range filter.
- **Item Master** — EDP items, category, unit, opening stock, minimum alert quantity, alert on/off, active flag; CSV import, ledger view, export/print. EDP numbers lock once transactions exist.
- **Purchase Indent** — multi-line replenishment requests, stock-at-request snapshot, factual “Receipt linked” / “Awaiting receipt” display, edit while preserving received lines, print/view.
- **Material Received** — supplier invoice entry per PO; multiple lines; PO lookup and PO details; PI auto-fill of outstanding quantities; duplicate-invoice protection; idempotent submission.
- **Material Issue** — issue to departments with live available-stock validation per line; balance captured per line; view/print.
- **Stock Balance** — computed per EDP: opening + received − issued, condition, last receipt/issue, filters, export/print.
- **Department Master** and **Supplier Master** — contact records with active flags.
- **Reports** — seven reports (below) with filters, CSV/Excel export and print.
- **Stock Alerts** — low/out-of-stock list, PI status, raise one or more purchase indents per alert, link to PI, adjust threshold, view last receipt.
- **Settings** — profile/permissions, users & roles, general settings, database & backup, audit log, about.

### Reports

1. **Department-wise** — summary by department + item, or detailed issue entries.
2. **PO-wise received** — aggregation strictly by **PO Number + EDP Number**.
3. **Purchase indent** — indent headers with item counts and linked-receipt lines.
4. **Material received** — invoice/PO/item history.
5. **Material issue** — department issue history.
6. **Item ledger** — opening stock, running balance, receipts and issues for one item.
7. **Stock balance** — full computed stock with summary counts.

Quantities are **never summed across different items or units**.

---

## 5. Stock and data rules

- **Available = Opening Stock + Total Received − Total Issued**, computed per EDP.
- `Stock_Balance` is a derived snapshot and can be rebuilt from transaction history at any time.
- **PO-wise totals** key on **PO Number + EDP Number**. The same PO can contain different items/units without their quantities mixing.
- **Low-stock alerts** are driven by the item’s minimum alert quantity. One alert can be linked to **multiple purchase indents** through `Stock_Alert_Purchase_Indents`.
- **Idempotency:** each transaction submission is logged in `Submission_Log`; retries do not duplicate rows.
- **Duplicate invoices** are rejected per supplier + invoice number.
- **Locking:** all writes run under `LockService`; changes are audited to `Audit_Log`.
- **Opening stock corrections** are Admin-only and audited; EDP numbers cannot be changed after transactions exist.
- Dates are displayed/entered as **DD-MM-YYYY**; the project timezone is **Asia/Kolkata**.

### Google Sheets tabs (auto-created)

`Item_Master`, `Department_Master`, `Supplier_Master`, `Purchase_Indent_Header`, `Purchase_Indent_Items`, `Material_Received_Header`, `Material_Received_Items`, `Material_Issue_Header`, `Material_Issue_Items`, `Stock_Balance`, `Stock_Alerts`, `Stock_Alert_Purchase_Indents`, `Users`, `Audit_Log`, `Settings`, `Submission_Log`.

---

## 6. Settings, backup and maintenance

- **General settings:** company name, automatic EDP numbering, rows per page, low-stock notifications, bootstrap permission, backup folder ID.
- **Database → Initialize / verify:** checks every sheet and recomputes derived stock.
- **Database → Rebuild stock & alerts:** recomputes `Stock_Balance` and active alerts from transaction history; never alters source transactions.
- **Database → Data quality check:** flags duplicate invoices, orphan rows, bad PI links and negative balances.
- **Backup now:** copies the spreadsheet into the configured Drive folder, keeping the latest 30 backups.
- **Enable daily backup:** installs/replaces a trigger that runs at **23:30 Asia/Kolkata** as the deployment owner.

### Optional sample data

From the Apps Script editor, call:

```js
seedSampleData('INSERT SAMPLE DATA');
```

It only works when `Item_Master` is empty and is intended for test spreadsheets only.

---

## 7. Troubleshooting

| Symptom | Fix |
| --- | --- |
| Boot screen says access denied | Sign in with a Google account that exists and is **Active** in `Users`, or let the first user bootstrap as Administrator. |
| Active user has a blank email | Use web-app access **Anyone with a Google account / USER_ACCESSING** (not anonymous). |
| “Include” or missing-file error | Ensure the HTML files are named `INDEX.html`, `CSS.html`, `JavaScript.html` and exist in the same Apps Script project. |
| Charts or icons missing | The app loads Chart.js and Lucide from public CDNs; allow those domains in the browser/network. |
| Changes not visible | Use the topbar refresh, or wait for the short server cache to expire. |
| Backup fails | Authorize Drive access; verify `BACKUP_FOLDER_ID` or use the default backup folder. |
| Edits rejected by a transaction | EDPs lock after transactions; received PI lines cannot be removed or re-itemed. |
| A request times out | Large first-time rebuilds can approach Apps Script limits; re-run Backend → Initialize and use smaller date ranges in reports. |

---

## 8. Security notes

- Access is controlled by Google sign-in plus server-side role checks.
- Never disable `ALLOW_AUTO_BOOTSTRAP` until at least one Administrator exists.
- Share the **spreadsheet** only with trusted administrators; the web app is the intended interface.
- Review **Audit_Log** for sensitive changes and run **Data quality** checks after imports.

---

**Version:** 1.0.0 · **Timezone:** Asia/Kolkata · **Runtime:** Apps Script V8
