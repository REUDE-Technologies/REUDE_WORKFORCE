# REUDE Workforce

Order-to-delivery platform for REUDE Technologies: a customer order becomes a project, the platform works out what has to be bought, raises purchase requests, generates tasks and follows the order through assembly, testing and dispatch.

| Stage | What the platform handles |
|---|---|
| 1. PO received | Order record linked to a product BOM; stock reserved; shortages listed |
| 2. Procurement verified | Draft purchase requests, quotes, approvals (CTO above the approval limit), purchase orders |
| 3. Tasks assigned | Tasks generated from the product work-breakdown template; owners assigned from the Tasks tab |
| 4. Components tracked | Shipments, goods receipt, inspection, stock, GST bills, reimbursement claims |
| 5. Assembly | Kit issue by pick list, digital traveller, serial numbers, deviations |
| 6. Testing and calibration | Test checklist, calibration factors, firmware/software versions, QC pass or fail, certificate |
| 7. Product delivery | Pre-dispatch checklist, packing list, dispatch, customer sign-off, estimate vs actual cost |

## Hosted prototype (no accounts or shared data)

Set `WORKFORCE_PROTOTYPE=browser` for the desired Vercel environment and redeploy. Visit the root
for an editable example, switch roles from the sidebar, or open `/shop`. Try **Customer view**,
**Driver view** and **Worker tasks → Worker view** from the first order. These links preview the
order in the same browser profile and site only. **Start over** clears this prototype's local data.

Use fictional data only. There is no server sync, cloud backup, AI, GPS, payment collection or
outbound messaging in this mode. Server workspace, photo and public data routes refuse access.
To switch to the staff version, remove the variable, complete the configuration below and redeploy.
No prototype records are imported. A missing setting never enables the walkthrough automatically.

### Review the sample order as a team

In one browser profile, switch roles using **Using the app as**. On the dashboard,
**My actions** opens the relevant order tab and **Waiting on** shows the next handoff.
These role switches simulate a workflow; they are not sign-ins or access control.

1. **Admin:** accept ORD-0001. **Procurement:** select a supplier quote, obtain approval,
   raise the PO and record accepted quantities. Management reviews quotes over the limit.
2. **Management, Procurement or Admin:** assign production task owners and due dates.
   Issue the kit once all parts are reserved and assignments are complete.
3. **Engineer:** sign each unit traveller and record test evidence. **QC:** try a failure,
   rework and retest, then certify each unit. The four built-in production tasks follow
   these checks. Worker-view jobs do not certify units or advance production.
4. **Admin or Management:** dispatch every unit. Try **Driver view**: a delivery report
   leaves the order awaiting receipt. Record proof and installation sign-off per unit
   in **Dispatch** to enable a customer rating. Close the cost report to finish.

Production records drive the dashboard, live tracking and customer timeline. There is no
separate shipment scan control in this mode. Before enabling shared data, review who may
approve a purchase, release a kit, sign QC, verify receipt and close the costs.

## Who can open what (staff deployment)

| Who | How they get in | What they see |
|---|---|---|
| Staff | Sign in with their Appwrite account; they must be in the Appwrite team `workforce` and their e-mail must be on a person in **Admin → Users & roles** | The whole app, limited by their workspace role (Admin, Procurement, Engineer, QC, Management) |
| Customer | The tracking link shared from the order page or sent by e-mail / WhatsApp (`/track/ORD-0001#access=…`) | Progress, expected date, photos, live map, UPI payment, invoice, rating |
| Worker | Their task link (`/task/ORD-0001?w=Name#access=…`) | Only their own tasks: Start, Mark done with one photo |
| Driver | The driver link (`/driver/ORD-0001#access=…`) | Start trip (live GPS every 20 s), Mark delivered |
| Anyone | `/shop` | Public website: products, reviews, request a quote, paste a tracking link |

The access key sits in the `#fragment` of the link, so it is never written to server logs or sent as a referrer. A link without a valid key is refused with “We could not find order …”. Orders created before this version get their keys the first time the workspace is saved; share the new links.

## How it is built

- `vercel-build.mjs`: stages the browser assets only. The workbook baseline and invoice samples are server inputs, not public files.
- `lib/prototype.js`: isolated browser walkthrough, sample data and same-browser previews.
- `lib/workspace.js`: loads and saves the shared workspace, merges independent edits from other devices, keeps unsynced edits in the tab and shows **Workspace synced / Changes pending / Changes not synced** in the sidebar. Conflicting edits are never overwritten silently: the banner offers *Retry*, *Export my edits* and *Reload shared version*.
- `lib/appwrite.js`: REST client for Appwrite (sign-in, team token for the APIs, Databases, Storage). `lib/tracking.js`, `lib/claims.js`, `lib/users.js`, `lib/accept.js`, `lib/alerts.js` keep the cross-device lists.
- `api/state.js`: administrator-only workbook baseline plus the shared workspace (private Vercel Blob, ETag compare-and-swap, a backup copy at most every 20 minutes). Only team members can read it; only Admins can change users and settings.
- `api/public.js`: sanitised views and actions for customers, workers and drivers (access keys required).
- `api/_access.js`: verifies the Appwrite team token on every staff request and maps the account to a workspace person.
- `api/notify.js`, `api/_mail.js`, `api/_wa.js`: customer / worker e-mail (Resend) and WhatsApp (Cloud API, optional).
- `api/invoice.js`: AI invoice reading and confirmation (Gemini or Groq, optional). `api/redu.js`: REUDE AI assistant (optional).
- `test/`: API tests with an in-memory store and a fake Appwrite (`npm test`).

## Deploy (Vercel + Appwrite)

1. **Appwrite project**: create a project in the Appwrite console and add a **Web platform** with the hostname of your deployment (for example `reude-workforce.vercel.app`). Create an API key with every Databases, Storage, Teams and Users scope (the key is only used by the setup scripts, never by the site).
2. **Set up the database, bucket and team** (either way is safe to repeat):
   - GitHub → Settings → Secrets and variables → Actions: secrets `APPWRITE_API_KEY`, `APPWRITE_ADMIN_PASSWORD`; variables `APPWRITE_ENDPOINT`, `APPWRITE_PROJECT_ID`, `APPWRITE_ADMIN_EMAIL`, `SITE_ORIGIN`. Then Actions → **Appwrite setup** → Run workflow.
   - Or locally: `APPWRITE_ENDPOINT=… APPWRITE_PROJECT_ID=… APPWRITE_API_KEY=… APPWRITE_ADMIN_EMAIL=… APPWRITE_ADMIN_PASSWORD=… npm run appwrite:setup`
   The log prints `APPWRITE_TEAM_ID` and `APPWRITE_ADMIN_USER_ID` to copy into Vercel. Every collection and the file bucket are readable and writable by team members only.
3. **Vercel project**: import this repository, add a private **Blob** store (Storage tab; this sets `BLOB_READ_WRITE_TOKEN`) and set the environment variables from `.env.example`: `VITE_APPWRITE_ENDPOINT`, `VITE_APPWRITE_PROJECT_ID`, `VITE_APPWRITE_DATABASE_ID`, `VITE_APPWRITE_BUCKET_ID`, `APPWRITE_TEAM_ID`, `APPWRITE_ADMIN_USER_ID`, `SITE_ORIGIN` and the optional keys (`RESEND_API_KEY`, `RESEND_FROM`, `GROQ_API_KEY` or `GEMINI_API_KEY`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`). Deploy.
4. **First sign-in**: the administrator signs in with the e-mail from step 2. The first save creates the shared workspace from `seed.json`. Then in **Admin → Users & roles** put each colleague's e-mail on their person.
5. **Add colleagues**: `npm run appwrite:member -- person@company.com "Full name" <password>` creates the Appwrite user, marks the e-mail verified and adds them to the team (or do the same in the Appwrite console). They can then sign in; their role comes from the workspace person with the same e-mail.
6. **Check**: `npm run appwrite:verify` (Appwrite is locked to the team) and Actions → **Smoke test (deployed site)** (sign-in screen shown, APIs refuse anonymous requests, no JavaScript errors).

Without complete settings the site shows a setup message instead of running in an open demo mode. Pushing to `main` does not deploy by itself unless the Vercel Git integration is connected.

## Local demo

`WORKFORCE_LOCAL_DEMO=1 vercel dev` (or any static server plus the API functions) runs the app without Appwrite: no sign-in, “Using the app as” switches roles, orders and files stay in the browser, and the sidebar shows **Local demo**. This mode is refused on Vercel production and preview deployments.

## Operations

- **Backups**: Admin → Data & backup exports the workspace as JSON; the server also keeps a copy before saves (`backup/` in the Blob store, at most one per 20 minutes). The JSON backup does not include Appwrite orders, claims or files.
- **Resetting**: *Reset to baseline* is refused while customer orders exist. Restoring a backup never removes existing orders.
- **Messages**: Admin → Settings shows whether e-mail / WhatsApp are connected and has test buttons. Until a domain is verified in Resend, mail reaches only the Resend account owner.
- **Invoices (AI)**: Admin, Procurement, Management and Engineer may upload; Admin, Procurement and Management may confirm. Confirming updates only the linked purchase lines, never stock.
