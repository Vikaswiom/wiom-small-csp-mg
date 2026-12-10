# Small-CSP MG — ₹7,500 guarantee progress page

Per-CSP progress for the 30-CSP minimum-guarantee pilot (offer 11–13 Dec 2026).
Page: `index.html?cspId=<id>` — opened from the CleverTap Home card with `{{ Profile.cspId }}`.

- `cohort.csv` — the 30 CSP ids
- `accepted.csv` — acceptance register (`csp_id,accepted_at,source`; `accepted_at` = `YYYY-MM-DD HH:MM` IST). Or set the
  `ACCEPT_CSV_URL` secret to a published Google Sheet CSV with the same columns (app beacon + ops phone acceptances).
- `refresh.py` — reads Metabase (db 113) → `data.json`. Rules in its docstring. Hourly via `.github/workflows/refresh.yml`
  (secret `METABASE_API_KEY`). Locally it uses the Mac Keychain item `wiom-metabase-api-key`.

Verified 10 Dec 2026: with all 30 set to accept on 10 Nov, the job returns 819 bookings / 84 installs — the same as the
hand-checked numbers for 10 Nov – 9 Dec.
`data.json` holds CSP ids and counts only — no names, phones or customer data.
