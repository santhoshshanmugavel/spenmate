# Phase 7H.6 — Project Identity Report

> Read-only verification. No writes, migrations, or deployments.  
> Date: 2026-11-14

---

## 1. Supabase CLI

| Property | Value |
|---|---|
| CLI version | 3.1.0 |
| `--linked` flag | **DEPRECATED** — CLI warns on every invocation; use `--remote` |
| `--read-only` flag | Required for SELECT queries; passes correctly |

---

## 2. Linked Project Reference

| Property | Value |
|---|---|
| Project ref | `wjaxxoselhlbjrtuhqlq` |
| Project name | Spencare |
| Organization ID | `dxrdzedersbzwdptxqfu` |
| Region | ap-southeast-2 (Sydney) |
| Status | ACTIVE_HEALTHY |
| PostgreSQL version | 17.6.1.166 |
| DB host | `db.wjaxxoselhlbjrtuhqlq.supabase.co` |
| **Supabase environment label** | **`production`** |

Source files confirming link:
- `supabase/.temp/linked-project.json` → `{"ref":"wjaxxoselhlbjrtuhqlq","name":"Spencare",...}`
- `projects list` API → `"linked": true`
- `supabase/config.toml` → `project_id = "spencare"` (local alias only)

---

## 3. Environment Variable Verification

| Variable | Points to |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `wjaxxoselhlbjrtuhqlq.supabase.co` (**remote**) |
| `SUPABASE_URL` | `wjaxxoselhlbjrtuhqlq.supabase.co` (**remote**) |
| `.env.example` baseline | `http://127.0.0.1:54321` (local dev default) |

The active `.env.local` overrides the local baseline and points both URL vars to the linked remote project.

---

## 4. ⚠️ CRITICAL FINDING — No Separate Staging Project

`npx supabase projects list` returns **exactly one project** in this Supabase account:

```
wjaxxoselhlbjrtuhqlq  Spencare  ACTIVE_HEALTHY  production
```

There is no staging project. There is no second project reference. The environment consistently labeled "staging" in Phase 7H.1–7H.5 planning documents refers to this same single project, which Supabase labels **production**.

**This is not staging. This is production.**

---

## 5. Staging vs. Production Identification

| Check | Expected | Actual | Assessment |
|---|---|---|---|
| Supabase environment label | staging | **production** | ❌ MISMATCH |
| Separate staging project exists | yes | **no** | ❌ NOT FOUND |
| Cron job target | staging.spencare.app or similar | **spencare.vercel.app** (production) | ❌ PRODUCTION URL |
| Project count in account | ≥2 | **1** | ❌ ONLY ONE |

The cron job registered in `cron.job` reads:
```
job: spencare-daily-summary-hourly
schedule: 0 * * * *  (every hour)
target: https://spencare.vercel.app/api/cron/daily-summary
```

`spencare.vercel.app` is the production Vercel deployment, not a staging preview.

---

## 6. Local Configuration

| File | Contents |
|---|---|
| `supabase/config.toml` | `project_id = "spencare"` (local identifier only, no remote URL) |
| `supabase/.temp/linked-project.json` | Confirms `wjaxxoselhlbjrtuhqlq` as linked |
| `.env.local` | Points to `wjaxxoselhlbjrtuhqlq` (remote/production) |

---

## Verdict

**Project identity confirmed as: `wjaxxoselhlbjrtuhqlq` (Spencare) — PRODUCTION.**

No staging project is configured, linked, or accessible. Phase 7H.6 cannot authorize staging execution because no staging environment exists in this account as inspected.

---

*Phase 7H.6 | Read-only. No writes.*
