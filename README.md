# CampusDrive
## 1. Project overview
CampusDrive. Name: ____. Roll number: ____. Problem 3.
Summary: Private, quota-limited file sharing for ABES clubs.

## 2. System parameters
Set in `backend/config.js`: quota 15 MB (15 x 1024 x 1024 bytes), share expiry 10 minutes, 3 versions, PDF/PNG/JPG/DOCX.

## 3. Technical architecture
```mermaid
flowchart LR
  U[Browser] --> F[Frontend on Vercel]
  F -->|REST + token| A[Express API on Render]
  A --> D[(Supabase Postgres)]
  A --> S[(Supabase Storage, private bucket)]
```
| Layer | Runs on | Service model and why |
|---|---|---|
| Frontend | Vercel | PaaS: we push files; hosting and CDN are managed |
| Backend | Render | PaaS: we supply code; Render manages the OS and runtime |
| Database | Supabase Postgres | PaaS: managed database that we program against |
| Storage | Supabase Storage | Managed cloud storage service (usually classed as IaaS) |

The whole app is SaaS to the clubs. Deployment model: public cloud. The API keeps no state, so it can restart freely.

## 4. Proof of zero cost
Vercel Hobby, Render Free, Supabase Free. Confirm before submitting: no card entered, no paid plan started.

## 5. Scaling to 800 users
One free Render instance buffers each file in memory (up to 50 MB per upload), so memory is likely to fail first.
Supabase's 5 GB egress and 1 GB storage limits come next (800 users could not all fill their own 15 MB).
Fix: add stateless instances behind a load balancer, and upload and download directly with short-lived signed URLs.

## 6. Setup and API
1. Create a Supabase project and run `backend/schema.sql`.
2. In `backend`: copy `.env.example` to `.env`, fill it, then `npm install` and `node --env-file=.env server.js`.
3. Serve `frontend` with `npx serve frontend`.
4. Deploy: Render root directory `backend` (build `npm install`, start `npm start`). Vercel root directory `frontend`; set the API URL in `config.js`.

Variables: SUPABASE_URL, SUPABASE_SERVICE_KEY, JWT_SECRET, ROLL_NO, FRONTEND_URL.

| Endpoint | Purpose |
|---|---|
| GET /health | Status and commit |
| POST /api/signup, POST /api/login, GET /api/me | Accounts |
| POST /api/files, GET /api/files | Upload, list |
| GET /api/files/{id}/download?version=n&preview=1 | Download or preview |
| POST /api/files/{id}/restore/{n} | Restore |
| DELETE /api/files/{id} | Delete (owner only) |
| POST /api/files/{id}/share, GET /s/{token} | Expiring links |
| GET /api/tenants/{id}/usage | Quota |
| GET /api/logs | Activity |

Bonus: deduplication within a club, and PDF/image previews.

## 7. Important links
Live demo: ____ | /health: ____ | Repository: ____ | Video: ____

## 8. Declaration
AI tools used: Claude (generated the initial code and README). Ownership statement: ____
