# Daily Expense Tracker

A lightweight, installable (PWA) web app to track daily income and expenses.
Every user signs in with Google and stores all of their own data in a Google Sheet
named **"Daily Expense Tracker Data"** inside *their own* Google Drive (`drive.file`
scope — the app can only touch files it created).

## Features
- Google sign-in, data stored privately in each user's own Google Sheet
- Custom categories (add or delete; you can also create one while adding a transaction)
- Income (`input`) and expense (`output`) transactions; tap any transaction to edit or delete it
- Bulk select transactions by **long-pressing** any transaction row (or tapping the **Select** button) to select individual items, whole groups, or all filtered transactions to delete in bulk or move to another category
- Filter transactions by category, and organize them by **Date** (newest ↔ oldest), **Category** (A → Z ↔ Z → A), **Highest amount**, or **Lowest amount**
- Import from a **Google Pay** statement (PDF), **PhonePe** statement (CSV), or **Money Manager** export (Excel `.xlsx`),
  with a review step, automatic category matching/creation, duplicate detection (re-importing the same file is safe), and an **Import history** log in **Manage** where you can select one or multiple past imports and **Undo** them cleanly
- Month view with previous/next arrows and a month picker
- Analytics: interactive category donut (expense or income) — tap the pie chart to open a larger **breakdown view** highlighting your largest category and each category's exact contribution to total spend — plus optional **Gemini AI Insights** (single month or 2–12 month range with optional custom question), change per category vs the previous month,
  12-month income-vs-expense histogram, and a daily spending histogram
- Compare any two months (e.g. Jan 2026 vs Jan 2025), with % change per category
- Light and dark themes
- Installable on phones (PWA) with instant cached startup and optional **30-day persistent login**
- **Admin mode** (configured via `ADMIN_EMAIL` env var in Vercel) to allowlist/remove users, toggle allowlist enforcement on/off, and control **Gemini AI access** both globally (for all users) and per individual user
- Fast & lightweight: plain HTML, CSS, and JS on the frontend (pdf.js loads from CDN only when importing a PDF), plus three tiny Vercel Functions in `api/`

---

## One-time Google Cloud Setup
1. In Google Cloud Console, enable the **Google Sheets API** and **Google Drive API**.
2. Configure **Google Auth Platform** (OAuth consent screen):
   - Audience: **External**, Publishing status: **Testing**.
   - Scopes: `.../auth/drive.file` and `.../auth/userinfo.email`.
   - Add your Google email under **Test users**.
3. Create an **OAuth client ID** of type *Web application*.
   - Add **Authorized JavaScript origins**: `http://localhost:8080` and `https://<your-app>.vercel.app`.
   - Leave Authorized redirect URIs empty (the popup auth-code flow uses `postmessage`).
4. Put the Client ID in `config.js`.

---

## Vercel Setup: Environment Variables, Admin Allowlist, Gemini AI & 30-Day PWA Login

All features stay **\$0 on the Vercel Hobby plan** (non-commercial personal use).

### Environment Variables in Vercel
Go to your Vercel project → **Settings → Environment Variables** and configure the variables below (no personal emails or secrets are hardcoded in the repository):

| Variable | Required? | Purpose |
|---|---|---|
| `ADMIN_EMAIL` | **Required for Admin mode** | Your admin Google email (supports comma-separated emails, e.g. `you@gmail.com` or `a@gmail.com,b@gmail.com`). Only matching accounts see **Manage → Admin · Allowlist**. |
| `BLOB_READ_WRITE_TOKEN` / `BLOB_STORE_ID` | **Auto-added by Vercel** | Created automatically when you connect a **Private Blob** store in **Vercel → Storage**. Stores the private `allowlist.json` (including Gemini AI access settings). |
| `GEMINI_API_KEY` | **Required for Gemini AI Insights** | Your Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey). Kept strictly server-side in `api/gemini.js`. |
| `GEMINI_MODEL` | Optional | Comma-separated fallback list of Gemini/Gemma text-out models. Defaults to `gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemma-4-31b-it,gemma-4-26b-a4b-it,gemini-3.8-flash,gemini-4-hydrogen,gemini-3.6-flash` (automatically falls back to the next model on `429` rate limits). |
| `GOOGLE_CLIENT_SECRET` | **Required for 30-day PWA login** | Your Google OAuth Web Client secret (from Google Cloud Console → Clients). Enables encrypted 30-day `HttpOnly` session cookies so the installed PWA stays signed in for a month. |
| `SESSION_SECRET` | Optional | Any long random string used to AES-256-GCM encrypt the 30-day session cookie (if omitted, a key is derived from `GOOGLE_CLIENT_SECRET`). |
| `ALLOWLIST_DISABLED` | Optional (emergency kill switch) | Set to `1` (or `true`) and redeploy to force-disable the Vercel allowlist and Gemini AI with **0 Blob reads**. Remove it to re-enable. |
| `GOOGLE_CLIENT_ID` | Optional | Overrides the default OAuth Client ID used by `api/auth.js` if you switch Google Cloud projects. |

> **Important:** After adding or changing any Environment Variable in Vercel, trigger a **Redeploy** (**Deployments → ⋯ → Redeploy**) so the serverless functions pick up the new values.

### 1. Enable the Admin Allowlist (Vercel Private Blob)
1. Open your project on [vercel.com](https://vercel.com) → **Storage** tab.
2. Click **Create** → **Blob** → choose **Private** access → give it a name (e.g. `expense-allowlist`) → connect it to your project (`Production` and `Preview`).
3. In **Settings → Environment Variables**, add `ADMIN_EMAIL` set to your Gmail address.
4. Redeploy once (**Deployments → ⋯ → Redeploy**).
5. Sign in with your admin Gmail account and open **Manage → Admin · Allowlist** to add/remove Gmail accounts or toggle enforcement on/off.

### 2. Enable Gemini AI Expense Analysis (Analytics View)
1. In Vercel → **Settings → Environment Variables**, add `GEMINI_API_KEY` with your Google AI Studio API key (and optionally `GEMINI_MODEL` if you want a specific model instead of `gemini-flash-latest`).
2. Redeploy once.
3. Open **Manage → Admin · Allowlist**:
   - Flip **Gemini AI analysis** ON (master switch for all users; turning it OFF immediately disables Gemini for everyone).
   - Toggle the individual **AI** switch on each allowlisted user row (or use **Enable all** / **Disable all**) to control exactly who can use Gemini.
4. **Quota protection:** Gemini access is checked both client-side (the AI card is hidden for non-allowlisted users so they make **0** `/api/gemini` calls, and generated reports are cached per period in the browser) and server-side inside `api/gemini.js` (Google token + allowlist verification before any Gemini API call).

### 3. Enable 30-Day Persistent Login (for the Installed PWA)
Without `GOOGLE_CLIENT_SECRET`, the app still caches your 1-hour Google access token and data snapshot in the PWA (so closing/reopening within an hour is instant), and asks you to tap *Continue* after 1 hour.

To stay signed in for **30 days** automatically in the installed PWA:
1. In Google Cloud Console → **Google Auth Platform → Clients** → click your Web client and copy the **Client secret**.
2. In Vercel → **Settings → Environment Variables**, add `GOOGLE_CLIENT_SECRET` (never commit this to GitHub!).
3. Redeploy once.
4. On the login screen, **"Stay signed in for 30 days"** appears—checked by default in the installed PWA and unchecked by default in regular browser tabs.

> **Testing vs. Production note for 30-day login:** While your Google Cloud app is in **Testing** mode, Google expires refresh tokens after **7 days**. Once you publish the app to **Production** (below), sessions last the full **30 days** before requiring a fresh login.

---

## Going Live: Publishing Google Cloud to Production (and Reverting Back)

### How to publish to Production (so you only manage users in your Admin panel)
While your Google Cloud app is in **Testing** mode, Google blocks anyone not on the Google Cloud **Test users** list *before* your app runs. Once your Vercel Admin allowlist is configured and tested:

1. First, sign in with your admin account, open **Manage → Admin · Allowlist**, verify the status pill shows **Active**, and add the Gmail addresses you want to allow.
2. Open [Google Auth Platform → Audience](https://console.cloud.google.com/auth/audience) in Google Cloud Console (make sure your project is selected in the top bar).
3. Under **Publishing status**, click **Publish app** and then **Confirm** on the confirmation dialog.
4. The status changes from **Testing** to **In production**.
   - Random Gmail users can now reach your Vercel allowlist check and are immediately blocked by `/api/allowlist` unless you've added them in **Manage → Admin · Allowlist**.
   - 30-day PWA persistent sessions now last the full 30 days instead of 7 days.
   - *Note:* If you don't submit for Google Brand Verification, new users still see Google's "Google hasn't verified this app" screen once and click **Advanced → Continue** (and Google applies an unverified 100-user lifetime cap, which is fine for friends/family).

### How to revert back to Testing mode (if any issue happens)
You can switch back at any time in one click:
1. Open [Google Auth Platform → Audience](https://console.cloud.google.com/auth/audience).
2. Under **Publishing status** (which shows *In production*), click **Back to testing** and confirm.
3. Immediately:
   - Google blocks every account except the ones listed in your Google Cloud **Test users** list (`Error 403: access_denied`).
   - Active Google OAuth consents/refresh tokens are reset, so allowed test users simply tap *Continue* on their next sign-in.
   - No user data is lost — every user's Google Sheet remains safely in their own Google Drive.

### Emergency Quota / Attack Protection (Disabling the Vercel Allowlist)
`/api/allowlist` verifies Google tokens *before* touching Vercel Blob (so unauthenticated spam uses **0 Blob reads**) and caches the allowlist in memory for 60 seconds. If you ever want to disable the allowlist completely:
1. **In-app toggle (no redeploy):** Open **Manage → Admin · Allowlist** and switch **Enforce Vercel allowlist** OFF. (Great when reverting to Google Cloud Testing mode or temporarily opening access.)
2. **Vercel env kill switch (0 Blob reads, 0 code edits):** In Vercel → **Settings → Environment Variables**, add `ALLOWLIST_DISABLED` = `1` and redeploy. `/api/allowlist` stops reading Vercel Blob entirely.
3. **Browser kill switch (0 Vercel Function calls):** Set `window.ALLOWLIST_ENABLED = false;` in `config.js` and push. Browsers won't call `/api/allowlist` at all.

---

## Run Locally
```
python3 -m http.server 8080
```
*(Static server runs the full app locally; `/api/*` endpoints run automatically on Vercel or via `npx vercel dev`.)*

## Deploy
Push to `main`. Vercel automatically installs `@vercel/blob`, deploys `api/allowlist.js` and `api/auth.js`, and serves the static app.
When changing frontend files, bump `VERSION` in `sw.js` so installed PWAs update right away.

## Install on Your Phone
- **Android (Chrome):** open the site, then tap the ⤓ icon in the header or use ⋮ → *Install app*.
- **iPhone (Safari):** tap Share → *Add to Home Screen*.

## Sheet Layout
- `Transactions`: ID, Date, Type (`input` = income, `output` = expense), Category, Amount, Note, Ref (statement transaction ID, used to skip duplicates), ImportID (links imported rows back to their import history entry)
- `Categories`: Name
- `Imports`: ImportID, ImportedAt, Source, FileName, Count, TxIDs (auto-created on first import; powers multi-import Undo)
