# Freshy ACC production rollout

This branch combines the approved UI with the production build and keeps the existing account provider. The invoice and A4 report template files are unchanged.

The password-only login UI is gated by `FRESHY_CONFIG.employeeDeviceBinding`. Leave the flag unset on production until the service supports both `GET /api/auth/device` and `POST /api/auth/device/login`, and a device can be enrolled and revoked for both employee and admin accounts. A new device needs a verified enrollment before it can display the account name and accept a password. The server needs to reject unbound, suspended, revoked and expired devices and enforce the existing staff access-hour checks. The login form must not map a password to an account, or cache the mapping between employee identifiers and email addresses. The app accepts the employee privacy notice from a same-origin `employeePrivacyPath`.

The updated `freshy-access` edge function persists the district for a new village or an existing village without a district. It preserves the previously issued village code, declines to overwrite an existing district, and fixes บ้านนาไฮ to เกษตรสมบูรณ์. The UI also works with the previous edge function. If a staff entry has no confirmed district it appears in the pending district view and can be classified by an administrator in settings. Deploy and test the edge function before advertising staff district assignment.

Verify real admin and staff enrollment and login, and disabled accounts on a protected deployment before enabling device binding. Verify previous data, mobile debt entries and a separate A4 printout for each district when validating the UI. The verified production rollback candidate at preparation was `dpl_5Q2CHk8fcZmZqHvnb1kneKhbEnip`.
