# ACC isolated review only
No production build, merge, scheduler, live database migration or live credentials.
Set ACC_ADMIN_EMAIL and ACC_ADMIN_EMPLOYEE_CODE server-side only in a separately approved release.
Bootstrap SQL requires approved admin code via database session setting freshy.bootstrap_admin_code and owner-selected verified account address; never execute existing setup on production.
Preview has no cron entries, no setup SQL, CSP restricts connect-src to same-origin, and all API entrypoints fail closed.
Legacy nested copies are excluded from this review; repository history is not cleaned or rewritten.

This draft combines the secret-separated review and the urgent quota safety candidate. Automatic Vercel deploy disabled on the draft branch. Do NOT merge or apply SQL until approved, encrypted backup and isolated restore verified.
