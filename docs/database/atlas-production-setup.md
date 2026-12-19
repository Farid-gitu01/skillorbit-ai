# MongoDB Atlas Production Database Setup — SkillOrbit AI

> Phase 3.0.2 · Separate Production Database Setup (Existing Free-Tier M0 Cluster)  
> **Never commit real credentials, connection strings, or passwords to Git.**

---

## 1. Architecture Summary

- **Connection module:** `backend/src/config/database.ts` (uses validated `MONGODB_URI` from `backend/src/config/env.ts`).
- **Connection pool & timeouts:** `maxPoolSize: 10`, `serverSelectionTimeoutMS: 5000`, `socketTimeoutMS: 45000`.
- **Failure & shutdown behavior:** Exits with code `1` on failed startup connect; closes HTTP server and Mongoose connection on `SIGINT`/`SIGTERM` with a 10-second forced-exit timeout.
- **Health check:** `GET /api/health` returns connection state only (`connected` / `disconnected` / `connecting` / `disconnecting`) — never exposes URI, host, or credentials.
- **Environment isolation:** Development and production databases live in separate logical databases (e.g., `skillorbit_dev` vs. `skillorbit_prod`) on the Atlas M0 cluster with **separate database users and credentials**.
- **Auto-seeding:** None. No test accounts or sample records are inserted automatically at startup.

---

## 2. Step-by-Step Atlas Configuration Procedure

### Step 1 — Create a Dedicated Production Database User (Least Privilege)

1. Open MongoDB Atlas → **Database Access** → **Add New Database User**.
2. Authentication Method: **Password**.
3. Username: use a dedicated production name such as `skillorbit_prod_app` (do **not** reuse your development user or admin user).
4. Password: click **Autogenerate Secure Password** (store immediately in a password manager — never in repository files).
   - If the generated password contains reserved URL characters (`@`, `:`, `/`, `?`, `#`, `[`, `]`, `%`), URL-encode it before placing it in `MONGODB_URI`.
5. Database User Privileges: select **Specific Privileges** (do **not** grant `Atlas admin` or `readWriteAnyDatabase`):
   - **Role:** `readWrite`
   - **Database:** `skillorbit_prod` *(leave Collection empty so it covers all 14 application collections)*
6. Click **Add User**.

### Step 2 — Configure Network Access (Strict IP Allowlist)

1. Open MongoDB Atlas → **Network Access** → **Add IP Address**.
2. **Do NOT use `0.0.0.0/0`.**
3. Add **only**:
   - Your backend hosting provider's documented **outbound static egress IP addresses / CIDR ranges** (configured once the backend host is chosen in the deployment phase).
   - Temporarily, your own current public IP (with a short expiration timer) **only** if running the one-time `npm run bootstrap:admin` CLI or index check from your workstation. Remove it afterward.
4. Confirm there are no stale or broad wildcard entries left active.

### Step 3 — Construct the Production `MONGODB_URI`

1. Open MongoDB Atlas → **Database** → **Connect** → **Drivers** (Node.js).
2. Copy the SRV connection string format and **explicitly include `/skillorbit_prod`** before the query string (omitting the database name causes Mongoose to default to `test`):

```text
mongodb+srv://<prod-user>:<url-encoded-prod-password>@<cluster-host>.mongodb.net/skillorbit_prod?retryWrites=true&w=majority
```

Verify:
- Scheme starts with `mongodb+srv://` (validated at startup by `backend/src/config/env.ts`).
- Database name is `skillorbit_prod` (different from development).
- Credentials belong exclusively to `skillorbit_prod_app`.
- Note: MongoDB creates `skillorbit_prod` and its collections automatically on first write/index build — no destructive migration or manual empty collection creation is required.

### Step 4 — Rotate Historical Development Credentials

- `atlas-credentials.env` was committed in an earlier Git commit (`c997738fb48b03768098573f0f2a3ef3a8b4199c`) before being removed from the working tree (`6be844ff93217cc5854ddcce3c8509aee5dc88b2`).
- **Rotate** that old Atlas user password (or delete the old user once replaced) before launch, and never reuse it for `skillorbit_prod_app`.

---

## 3. Securely Configuring `MONGODB_URI` in the Hosting Provider

When deploying the backend in Phase 3.0.3+:

1. Open your hosting provider's **Environment Variables / Secrets** settings UI (for the **backend service only**).
2. Add the encrypted secret variable:
   - Key: `MONGODB_URI`
   - Value: your `skillorbit_prod` connection string from Step 3.
3. Also verify `NODE_ENV=production` is set (enables strict SMTP validation, production CORS, and `Secure` cookies).
4. **Never** add `MONGODB_URI` to:
   - Frontend hosting environment variables.
   - Any variable prefixed with `VITE_`.
   - Any file committed to Git.

---

## 4. First-Boot Indexes & Admin Bootstrap

1. **Indexes:** Mongoose `autoIndex` is enabled by default. On first production boot against the empty `skillorbit_prod` database, Mongoose builds all declared unique, compound, sparse, text, and TTL indexes across all 14 models (including TTL indexes on `Notification.expiresAt` and `AuditLog.createdAt` at 2 years).
   - Free-tier M0 limit check: all collections have 2–9 indexes (well below Atlas's 64-index/collection limit).
   - Note: `server.ts` explicitly imports `models/index.ts` (13 models) before connecting; `AiConversation` registers automatically when `app.ts` loads `ai-chat.service.ts`.
2. **Verify health after deployment:**
   - Call `GET https://<your-backend-domain>/api/health`
   - Expected HTTP `200` with `"database": "connected"` and `"status": "ok"`.
3. **One-time Admin account bootstrap (manual):**
   - Run `npm run bootstrap:admin` once against `skillorbit_prod` (interactively or with temporary `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` env vars).
   - The script refuses to run if an admin account already exists, hashes the password with bcrypt (cost 12), and writes an `AuditLog` record.
   - Immediately remove any temporary `ADMIN_PASSWORD` variable from the environment afterward.

---

## 5. Atlas M0 Free-Tier Operational Notes

- **Storage quota:** 512 MB shared across all databases in the M0 cluster — monitor total usage (including `AuditLog` and `Resume` metadata). `AuditLog` auto-expires records after 2 years via TTL index.
- **Connection limit:** 500 concurrent connections on M0. With `maxPoolSize: 10`, a single backend instance uses at most 10 sockets.
- **Backups:** M0 free tier does not include automated Atlas continuous cloud backups. Periodically export read-only backups using `mongodump --uri="<prod-uri>" --db=skillorbit_prod --out=<local-secure-dir>` if data recovery is required.
- **Idle/cold-start resilience:** Backend `serverSelectionTimeoutMS: 5000` fails fast on unreachable clusters; ensure hosting restarts unhealthy containers cleanly.
