# REUDE Platform 3.2 · Workforce

This is the staff application, not a browser-only demo. It keeps the REUDE project engine, approvals, role-based views, audit chain and same-origin API. Cloudflare Pages uses a bound SQLite-backed Durable Object, with no external database or Vercel function required. The rest of the repository is the earlier Workforce implementation. **Build this application from the platform directory only.**

## Staff and practice sites

- **Staff:** https://workforce.reude.tech/ uses Cloudflare Pages with an API binding to the Workforce Worker. This release starts a new, empty SQLite workspace. The former office has no route in this deployment and is retained for recovery only. Its users, passwords, sessions and records have not been imported.
- **First Admin only:** open the private **REUDE Admin Setup** launcher under the original Windows account on the setup PC. Choose the name, work email and a unique password (at least 15 characters) on the HTTPS staff site, confirm and select **Create Admin**. A new launch gives another 15 minutes until the first successful save. Reopening it once setup is complete only leads to normal staff sign-in. Never send the launcher or the private setup tab to a tester. The deployment has only the public verification key; no password or default Admin is provisioned.
- **After saving:** complete **Your details**, check **Company rules**, and add a named CEO via **People → New account**. Give each staff member an individual login. Keep at least two authorized people with working access. The setup tool is not password recovery. Future Admins are added from **People** by the CEO or an Admin.
- **Public practice:** https://reude-workforce-demo.pages.dev/ uses the sample ID `REUDE-DEMO` with no password. The 11 roles are fictitious. Every tab has a separate in-memory office; refresh or select **Start over** to discard edits. Do not enter private or company data.

### Release safeguards

Deploy the staff Worker and the staff Pages project together. Git alone is not a deployment. Keep the production origin, object ID and class stable. Preserve the configured `FIRST_ADMIN_P256` public key until the owner finishes; `--keep-vars` protects existing settings. Never distribute an unprotected signing key, production database, backup, setup URL or Windows-bound binary in source control. If the PC is replaced before setup, an authorized deployment owner must rotate only the public setup key on the still-empty office. Once activated neither a new key nor a new invitation reopens setup. Do not reset the database or restore a historical Worker to recover a login. No publicly usable setup or password reset code is provided.

The archived PostgreSQL migration procedure below is not part of the current clean deployment. Do not run the receiver on this production Worker. The separate historical sandbox requires `WORKSPACE_MODE=migrated` on an isolated non-production origin; never use it on production.

## What changed

| Task | Where it lives | Server rule |
| --- | --- | --- |
| Product oversight | People → CPO, Home, Offerings and Tasks | The CPO reports to the CEO and can maintain offerings, project details, tasks and support work, without finance, user administration or approval powers. No account is created automatically. |
| Correct a ticket | Support → ticket → Edit ticket | Only its responsible team can correct an open ticket. Messages and the original clock are retained. Priority cover still halves the applicable time. |
| Correct a vendor bill | Invoices → Correct | Finance, Admin or Manager can correct a pending bill. Keep its ID, original creator, evidence, party and order. Recheck quantities and all other related bills. Neither the creator nor an editor can approve. Approved, paid and rejected bills are not editable. |
| Adjust customer milestones | Project → Commercial or Payments → Split / Edit | Finance or CEO may divide an unbilled line, or redistribute amounts between unbilled lines at the same stage. This cannot increase the order total or bypass the advance. Issued amounts are locked. A revised due date updates the linked sales invoice. |
| Correct a receipt | Payments → Receipt history → Reverse; then Approvals | A CEO request needs an independent Finance decision and vice versa. Rejection changes no money. Approval retains the original entry, prevents reuse of its reference and recomputes the balance, invoice status and progress. No funds are moved at a bank. |
| Clean up records | Projects → Lost or cancelled → Archive; then Archived → Restore | CEO or CPO can freeze a closed job with a reason. Unsettled invoices, waiting approvals, open purchases and other unresolved obligations block archiving. Tracking and writes are disabled. Restore returns the same ID and closed status. No hard deletes. |
| Contact privacy | Customer records | Only CEO, CTO, CPO, CMO, Admin and Finance receive the structured contact, address, GSTIN and private remarks fields. The technical roles that see customers receive a reduced record. Do not put personal information in shared text or general uploads. |

The role matrix is under People. Dates show the year, timestamp displays use India time and input is day first. Finance separates issued balances, unbilled amounts, future instalments and reversed receipts.

## Local release checks

Use Node 24. From the platform directory:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run test:browser
npm run check:site
npm run check:receiver
```

The browser test uses a separate headless Chrome profile, an in-process SQLite Workers runtime, random synthetic credentials and intercepted local requests. It requires Chrome in the standard location or an explicit `REUDE_TEST_CHROME` path. The automated browser run switches off 3D. The tests do not require cloud credentials or access to the original office. Both build checks are dry runs. The optional older split-host transport is covered for compatibility only; there is no release step to deploy it.

## Hosting options and cost controls

* Prefer **Workers Free** for a strict free-only deployment. Check the Workers plan, not the website plan. Free has daily quotas and limited CPU; operations may stop when allowances are exhausted. Verify capacity, including sign-in, before cutover.
* An **existing Workers Paid account** requires explicit owner approval for shared, metered usage. A new Worker shares the subscription with other workloads. Workers, Durable Object requests, duration, read/write operations and stored data can incur charges beyond the included allowances. This branch does not create a trial, change a plan, manage billing or set account-wide limits or alerts. Do not change any of those without a separate decision from the account owner.
* Confirm the exact account and inspect [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [billable usage](https://developers.cloudflare.com/billing/manage/billable-usage/). Deploy from the platform directory with an explicitly pinned account. Do not publish the repository root, migration data or secrets. The local tests and dry runs incur no cloud usage.

## Historical reference only: controlled switch from the original office

These are manual operator steps. No credentials, snapshots, personal information, reports or production exports belong in the repository. The destination has no public first-owner signup, demo login or reset route. It fails closed until a verified migration is active.

1. Confirm the account owner, data location, business-use requirements, approved Workers plan, backup policy, and a new unused Worker name. Pin `CLOUDFLARE_ACCOUNT_ID` for the approved account. Use the **same account, name, class, namespace and object ID** in the receiver and site configurations. Confirm the exact HTTPS `workers.dev` origin with no trailing slash. Do not target the original Worker. Check that the source owner can sign in and that an independent, encrypted, restorable backup includes database records, users, logins, counters, files and history. The normal JSON export is not such a backup.
2. Verify capacity with a **separate synthetic workspace** before moving staff. Agree a maintenance window with the owner, then stop source writes, sign-ins and synchronisation. The migration tool uses read-only source transactions; it does not freeze the source. Never allow both offices to accept writes from staff. Keep the original available for rollback. Use the original `DATABASE_URL` only through trusted local process environment injection. The read-only `npm run inventory` operation reports counts, not contents.
3. On the **new, empty** target deploy the temporary receiver with `npx --no-install wrangler deploy --config wrangler.receiver.jsonc --name <new-name>`. Set a fresh, single-use `REUDE_TRANSFER_SECRET` of at least 40 cryptographically random characters via Wrangler secret input. Do not put its value in commands, source or chat. Confirm the actual hostname and account in the dashboard. The receiver has no staff UI. Never deploy the receiver over a working office.
4. In a trusted local process supply `DATABASE_URL`, the verified `TRANSFER_ORIGIN`, the transfer secret, and `CONFIRMED_MAINTENANCE=source-is-quiet` only while the source is quiet. Run `node tools/transfer.mjs --stage <verified-origin>`, then `--activate` and `--verify` with the same origin. Check matching record, user, activity and file counts. A single consistent snapshot up to 12 MB and individual files up to 4 MB are supported. Old sessions and temporary rate limits are excluded. Do not reset a staged or active office. If source changes, validation fails or an action is interrupted, stop, check the current state and reconcile rather than retrying blindly.
5. After verification remove the temporary secret and replace the receiver with the site on the **same** Worker, using `npx --no-install wrangler deploy --name <new-name> --var STAFF_ORIGIN:<verified-origin>`. Pass the same origin on future deployments. Never put a source database URL on the deployed Worker. Check that transfer paths are gone, the state endpoint reports demo disabled and unauthenticated reads are denied.
6. Verify the owner's real sign-in, expected record counts, activity verification, permitted upload, role restrictions, customer tracking and mobile use. Arrange a separate ongoing backup and restore procedure. Confirm quota headroom. Only then switch staff links with the owner's approval. If checks fail before new writes, keep the original authoritative. After any staff writes, reconcile them before rollback. No DNS change, deletion, plan conversion or old-service cancellation is part of this branch.

The supported size is one small office. Full data sync occurs on changes; unchanged refreshes use a sequence check. Visible, active tabs check once a minute. Hidden and offline tabs skip polling, as do desks idle for five minutes. Returning to work refreshes the view; saving still synchronises immediately. Review the usage dashboard periodically, especially during onboarding and file imports.
