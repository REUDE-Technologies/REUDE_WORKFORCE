# REUDE Platform 3.2 · Workforce

This is the staff application, not a browser-only demo. It keeps the REUDE project engine, approvals, role-based views, audit chain and same-origin API. The default Cloudflare build uses Static Assets and a single SQLite-backed Durable Object, with no external database or Vercel function required after cutover. The rest of the repository is the earlier Workforce implementation. **Build this application from the platform directory only.**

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

## Deployment boundary: Workers Free only

* Do not enable a paid plan, trial, card, metered add-on, paid storage or paid build product. Verify **Workers Free** on the exact organization before doing anything live. A free website plan or a browser login alone does not confirm the Workers plan. Use direct Wrangler deployment with an explicitly pinned account, not a new Git integration. Do not deploy the repository root or grant an existing hosting integration access to the new data.
* Free quotas are shared with other workloads on the account. At this release the published limits include 100,000 dynamic Worker requests/day, a 10 ms Worker CPU allowance and separate SQLite Durable Object limits including 5 million rows read/day, 100,000 rows written/day and 5 GB total storage. Static asset requests are free. Free limits can cause requests to fail; never silently upgrade or weaken authentication. Verify CPU, sign-ins and uploads with synthetic data before approving a migration.
* Check [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) at launch. This project does not manage billing or existing subscriptions. A code push does not migrate or cancel the previous service.

## Controlled switch from the original office

These are manual operator steps. No credentials, snapshots, personal information, reports or production exports belong in the repository. The destination has no public first-owner signup, demo login or reset route. It fails closed until a verified migration is active.

1. Confirm the account owner, data location, business-use requirements, free-plan status, backup policy, and a new unused Worker name. Pin `CLOUDFLARE_ACCOUNT_ID` for the approved account. Use the **same account, name, class, namespace and object ID** in the receiver and site configurations. Confirm the exact HTTPS `workers.dev` origin with no trailing slash. Do not target the original Worker. Check that the source owner can sign in and that an independent, encrypted, restorable backup includes database records, users, logins, counters, files and history. The normal JSON export is not such a backup.
2. Verify Free plan headroom with a **separate synthetic workspace** before moving staff. Agree a maintenance window with the owner, then stop source writes, sign-ins and synchronisation. The migration tool uses read-only source transactions; it does not freeze the source. Never allow both offices to accept writes from staff. Keep the original available for rollback. Use the original `DATABASE_URL` only through trusted local process environment injection. The read-only `npm run inventory` operation reports counts, not contents.
3. On the **new, empty** target deploy the temporary receiver with `npx --no-install wrangler deploy --config wrangler.receiver.jsonc --name <new-name>`. Set a fresh, single-use `REUDE_TRANSFER_SECRET` of at least 40 cryptographically random characters via Wrangler secret input. Do not put its value in commands, source or chat. Confirm the actual hostname and account in the dashboard. The receiver has no staff UI. Never deploy the receiver over a working office.
4. In a trusted local process supply `DATABASE_URL`, the verified `TRANSFER_ORIGIN`, the transfer secret, and `CONFIRMED_MAINTENANCE=source-is-quiet` only while the source is quiet. Run `node tools/transfer.mjs --stage <verified-origin>`, then `--activate` and `--verify` with the same origin. Check matching record, user, activity and file counts. A single consistent snapshot up to 12 MB and individual files up to 4 MB are supported. Old sessions and temporary rate limits are excluded. Do not reset a staged or active office. If source changes, validation fails or an action is interrupted, stop, check the current state and reconcile rather than retrying blindly.
5. After verification remove the temporary secret and replace the receiver with the site on the **same** Worker, using `npx --no-install wrangler deploy --name <new-name> --var STAFF_ORIGIN:<verified-origin>`. Pass the same origin on future deployments. Never put a source database URL on the deployed Worker. Check that transfer paths are gone, the state endpoint reports demo disabled and unauthenticated reads are denied.
6. Verify the owner's real sign-in, expected record counts, activity verification, permitted upload, role restrictions, customer tracking and mobile use. Arrange a separate ongoing backup and restore procedure. Confirm quota headroom. Only then switch staff links with the owner's approval. If checks fail before new writes, keep the original authoritative. After any staff writes, reconcile them before rollback. No DNS change, deletion, plan conversion or old-service cancellation is part of this branch.

The supported size is one small office. Full data sync occurs on changes; unchanged refreshes use a sequence check. Hidden tabs do not poll and inactive visible tabs slow down. Review the usage dashboard periodically, especially during onboarding and file imports.
