# Daily Expense Tracker

A lightweight, installable (PWA) web app to track daily income and expenses.
No backend: you sign in with Google and all data is stored in a Google Sheet
named **"Daily Expense Tracker Data"** in *your own* Drive. The app uses the `drive.file`
scope, so it can only access files it created.

## Features
- Google sign-in, data stored in your own Google Sheet
- Custom categories (add or delete; you can also create one while adding a transaction)
- Income (`input`) and expense (`output`) transactions; tap any transaction to edit or delete it
- Bulk select transactions (individual, by day, or all in a month) to delete in bulk or move to another category
- Transactions grouped by date, with daily totals
- Import from a **Google Pay** statement (PDF) or **PhonePe** statement (CSV), with a review step,
  automatic category suggestions, and duplicate detection (re-importing the same file is safe)
- Month view with previous/next arrows and a month picker
- Analytics: category donut (expense or income), change per category vs the previous month,
  12-month income-vs-expense histogram, and a daily spending histogram
- Compare any two months (e.g. Jan 2026 vs Jan 2025), with % change per category
- Light and dark themes
- Installable on phones (PWA) with an offline app shell
- No frameworks or chart libraries: plain HTML, CSS and JS for fast loads (pdf.js is loaded from a CDN only when you import a PDF)

## One-time Google setup
1. In Google Cloud Console, enable the **Google Sheets API** and the **Google Drive API**.
2. Configure the OAuth consent screen: add the scopes `drive.file` and `userinfo.email`,
   and add test users while the app is in Testing mode.
3. Create an **OAuth client ID** of type *Web application*. Add authorized JavaScript
   origins, e.g. `http://localhost:8080` and `https://<your-app>.vercel.app`.
4. Put the client ID in `config.js`.

## Run locally
```
python3 -m http.server 8080
```

## Deploy
Push to `main`. Vercel serves the folder as a static site (Framework: Other, no build command).
When you change files, bump `VERSION` in `sw.js` so installed apps pick up the update right away.

## Install on your phone
- **Android (Chrome):** open the site, then tap the install icon in the header or use ⋮ → *Install app*.
- **iPhone (Safari):** tap Share → *Add to Home Screen*.

## Sheet layout
- `Transactions`: ID, Date, Type (`input` = income, `output` = expense), Category, Amount, Note, Ref (statement transaction ID, used to skip duplicates)
- `Categories`: Name
