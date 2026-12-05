# Daily Expense Tracker

Static, backend-free app. Google sign-in (Google Identity Services) + Google Sheets API. Each user's data lives in a sheet named "Daily Expense Tracker Data" in their own Drive (scope `drive.file`, so the app only touches files it created).

## One-time Google setup
1. Google Cloud Console → create project → enable **Google Sheets API** and **Google Drive API**.
2. OAuth consent screen → configure; add scopes `drive.file`, `userinfo.email`; add test users while in testing mode.
3. Credentials → Create **OAuth client ID** → *Web application*. Add Authorized JavaScript origins (e.g. `http://localhost:8080` and your hosting URL).
4. Put the client ID in `config.js`.

## Run
```
cd expense-tracker && python3 -m http.server 8080
```
Host anywhere static (GitHub Pages, Netlify, Firebase Hosting).

## Sheet layout
- `Transactions`: ID, Date, Type (`input`=income / `output`=expense), Category, Amount, Note
- `Categories`: Name
