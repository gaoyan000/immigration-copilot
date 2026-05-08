# Immigration Copilot — v1 Design

**Status:** Draft
**Last updated:** 2026-05-08
**Owner:** gaoyan.hrb@gmail.com

---

## 1. Vision & Positioning

**What it is:** A workflow copilot that helps immigrants organize materials, understand official documents, and track case progress.

**What it is *not*:** An AI lawyer. We never give legal advice, predict outcomes, or auto-fill forms. Every output is framed as "explanation" or "organization."

**One-line pitch:** *"We don't get you a visa. We make sure you don't lose your mind getting one."*

**Why this framing matters:**
- Sidesteps Unauthorized Practice of Law (UPL) liability
- Honest about LLM hallucination risk in a high-stakes domain
- We compete with anxiety, not lawyers ($5–10k engagements)

---

## 2. Target Wedge

**Primary:** H1B → EB2/EB3 green card path.

| Segment | ARPU | Urgency | Cycle Length | Priority |
|---|---|---|---|---|
| **H1B → EB2/EB3 GC** | High | High | 3–10 yrs (long retention) | **v1** |
| F1 → OPT → H1B | Medium | High | 1–3 yrs | v2 |
| B1/B2 visitor | Low | Medium | Weeks | Skip |

**Geographic skew:** Indian and Chinese applicants dominate the EB2/EB3 backlog. Bilingual (EN + 中文) content from day one is a competitive advantage.

---

## 3. Product Surface

Four features, ranked by leverage. Only #1 ships in v1.

### 3.1 Document Analyzer *(killer feature → MVP)*
User uploads: RFE, NOID, I-797, receipt notice, denial letter.
Output:
- Plain-language **summary**
- **Deadlines** extracted with calendar export
- **Required actions** as a checklist
- **Risk flags** (with disclaimer)

**Why it wins:** demonstrable value in <30 seconds. Naturally viral. Low surface area, high ROI.

### 3.2 Form Explainer *(v2)*
Inline tooltips on confusing form fields. Best as a Chrome extension overlaid on USCIS forms.

### 3.3 Smart Checklist *(v2)*
Per-case-type checklists with document upload, auto-validation, missing-doc reminders, stage tracking.

### 3.4 Personalized Roadmap *(v3)*
Templated paths for common transitions. Heavily templated, not free-generation, due to hallucination risk.

---

## 4. MVP Scope (2–3 weeks)

**Build only the Document Analyzer.**

### Success criteria
- Parse 5 most common USCIS document types: RFE, NOID, I-797 series, denial, receipt notice
- ≥90% accuracy on deadline extraction (measured against hand-labeled set of 50 real docs)
- <15s end-to-end latency per document
- One-line summary that ≥80% of test users say "matches their understanding" after reading the original

### Explicit non-goals for MVP
- No roadmap, no checklists, no form filling
- No accounts beyond email-for-results (anonymous upload OK)
- No mobile app
- No multi-document case files

---

## 5. Architecture

### 5.1 Stack summary

| Layer | Choice | Rationale |
|---|---|---|
| Frontend | Next.js + Tailwind + shadcn/ui on **Cloudflare Pages** | Familiar from finviz-tracker; edge SSR |
| API | **Hono on Cloudflare Workers** | Edge latency; same runtime as Pages functions |
| Database | **Cloudflare D1** (SQLite) + **Drizzle ORM** | Free; portable schema if we migrate to Postgres later |
| Storage | **Cloudflare R2** | Zero egress fees — critical for PDF-heavy app |
| Cache / sessions | **Cloudflare KV** | FAQ cache, lightweight session data |
| Async jobs | **Cloudflare Queues** | Document processing pipeline |
| LLM proxy | **Cloudflare AI Gateway** | Free caching, retries, observability |
| LLM | **Claude Sonnet 4.6** (via AI Gateway) | Best structured output + vision |
| OCR | **DeepSeek OCR API** | Cheap, accurate, simple integration |
| Auth | **Better Auth** (sessions in D1) | Free, modern, Workers-compatible |
| Repo / CI | **GitHub** + GitHub Actions → Wrangler deploy | Standard CF workflow |

### 5.2 System diagram

```
GitHub repo (monorepo)
├── frontend/         Next.js app          → Cloudflare Pages
├── worker/           Hono API + queue consumers → Cloudflare Workers
├── shared/           TS types + Zod schemas
└── data/             Hand-curated YAML (FAQ, case templates)

Cloudflare runtime
├── Pages           Next.js edge SSR
├── Workers (api)   HTTP endpoints, auth, upload init
├── Workers (queue) Async document processing
├── D1              cases, users, checklist_state, faq_cache
├── R2              uploaded PDFs (encrypted, 30-day TTL)
├── KV              session, faq_lookup, rate_limit
├── Queues          doc.process queue
└── AI Gateway      proxies Claude + DeepSeek calls

External services
├── Claude API (Anthropic)   structured analysis
├── DeepSeek OCR API          PDF/image text extraction
└── Better Auth + Resend      email magic links
```

### 5.3 Document analysis pipeline

```
1. User uploads PDF
   → Worker validates (size, type, virus scan via CF)
   → Stores encrypted in R2 with random key
   → Inserts row into D1 `documents` (status: pending)
   → Enqueues message to `doc.process` queue
   → Returns job_id to frontend

2. Queue consumer Worker picks up job
   → Fetches PDF from R2
   → Calls DeepSeek OCR API → raw text
   → Calls Claude Sonnet 4.6 via AI Gateway with:
       - System prompt (extraction rules + non-legal-advice guardrails)
       - OCR text
       - Zod schema for structured output
   → Validates response against schema (retry once on failure)
   → Writes result to D1 `documents` (status: complete)

3. Frontend polls /api/documents/:id (or SSE)
   → Renders structured result with citations to source text
   → Offers calendar export (.ics) and PDF summary download
```

### 5.4 Why this works on Workers

**Workers limits we must respect:**
- 30s CPU time on paid plan — fine, we offload OCR to DeepSeek
- 128 MB memory — fine, we never hold full PDFs in memory (stream to R2, stream to OCR API)
- No native libraries — fine, we don't run OCR or PDF parsing locally

**The architecture deliberately puts heavy lifting outside Workers:** DeepSeek does OCR, Claude does analysis. Workers orchestrate.

---

## 6. Data Strategy

### Phase 1 (v1 MVP)
**Hand-curated data only.** Stored as YAML in `data/` directory, loaded into Worker at build time.

```
data/
├── case_templates/
│   ├── i129_h1b.yaml          # required evidence, common pitfalls
│   ├── i140_eb2.yaml
│   ├── i485.yaml
│   ├── i765_ead.yaml
│   └── i131_ap.yaml
├── document_schemas/
│   ├── rfe.yaml               # extraction rules: deadline, requested_evidence
│   ├── noid.yaml
│   ├── i797.yaml
│   ├── denial.yaml
│   └── receipt.yaml
└── faq.yaml                   # ~30 plain-language explanations
```

### Sources for hand-curation
1. **USCIS form instruction PDFs** (`uscis.gov/forms`) — authoritative for required evidence
2. **USCIS Glossary** (`uscis.gov/tools/glossary`) — for FAQ
3. **USCIS Policy Manual** (`uscis.gov/policy-manual`) — for edge-case rules
4. **Redacted samples on Reddit / AILA** — for the 50-document eval set

### Phase 2 (v2)
Build RAG index over USCIS Policy Manual + form instructions using **Cloudflare Vectorize**.

### Phase 3 (real moat)
Aggregate anonymized patterns from users:
- Most common RFE reasons by case type
- Documents most often missing
- Realistic timelines vs. official estimates

This is the moat. It compounds with users.

### Stay-current mechanism (v1)
- Federal Register email alert for "USCIS"
- Weekly cron Worker that diffs SHA-256 of form instruction PDFs
- Slack/email ping when something changes → manual re-curation

---

## 7. Database Schema (v1)

Drizzle ORM definitions. Kept minimal.

```typescript
// users — created on first email magic-link
users {
  id: text (uuid) PK
  email: text UNIQUE
  created_at: integer (unix ms)
  locale: text  // 'en' | 'zh'
}

// documents — uploaded files and analysis results
documents {
  id: text (uuid) PK
  user_id: text FK → users.id (nullable for anonymous)
  r2_key: text                  // path in R2
  doc_type: text                // 'rfe' | 'noid' | 'i797' | 'denial' | 'receipt' | 'unknown'
  status: text                  // 'pending' | 'ocr' | 'analyzing' | 'complete' | 'failed'
  ocr_text: text                // raw OCR output
  analysis_json: text           // Zod-validated structured result
  error_message: text
  created_at: integer
  completed_at: integer
  expires_at: integer           // auto-purge after 30 days
}

// usage_events — for billing + analytics
usage_events {
  id: text (uuid) PK
  user_id: text FK
  event_type: text              // 'doc_upload' | 'doc_analyzed' | 'payment'
  metadata_json: text
  created_at: integer
}
```

PII handling: encrypt OCR text and analysis JSON at rest using a per-user key derived from a master KMS secret. Auto-purge documents after 30 days via scheduled Worker.

---

## 8. Pricing (v1)

**Per-case pricing.** No subscription until v2 features (Checklist, Roadmap) justify recurrence.

| Plan | Price | Includes |
|---|---|---|
| Single doc | $19 | 1 document analysis |
| 3-pack | $39 | 3 analyses, 90-day window |
| Free preview | $0 | Document type detection + 1-line summary (no deadlines, no actions) |

**Why free preview:** lowers anxiety to try, demonstrates value, converts to paid for full output. Avoid heavy freemium that exhausts user lifetime.

Payments via **Stripe Checkout** (no PCI scope), webhooks → Worker → D1.

---

## 9. Go-to-Market

Skip SEO for the first 6 months. Too slow vs. law firms.

### Channel priority
1. **Reddit** — r/h1b, r/immigration, r/f1visa, r/USCIS. Answer questions genuinely; product CTA only after credibility.
2. **YouTube Shorts / TikTok** — "What 'Request for Evidence' actually means in 60 seconds." High-intent.
3. **小红书 / 抖音** — bilingual founder advantage; Chinese H1B/EB2/NIW community is large and underserved.
4. **Lawyer partnerships (v2)** — small immigration firms who want a tool to give clients. Revenue share or white-label.

---

## 10. Moat

In order of durability:
1. **Structured workflow data** — templates, checklists, edge-case library accumulated over 1–2 years
2. **Brand trust** — being the "honest AI tool that admits limits" is differentiating in a low-trust market
3. **Distribution** — Reddit/YouTube/小红书 audience compounds
4. **Lawyer partnerships** — switching costs once integrated

Not a moat: the AI itself, the code, the UI.

---

## 11. Risk Register

| Risk | Mitigation |
|---|---|
| LLM hallucinates legal advice → user files wrong | Structured Zod outputs, mandatory citations, "not legal advice" disclaimer on every page, no free-form generation |
| UPL (Unauthorized Practice of Law) lawsuit | Frame as "explainer/organizer," lawyer advisor on retainer for ToS review, clear scope language |
| USCIS changes form/process → templates stale | Weekly PDF hash diff cron, Federal Register alerts |
| User PII breach (very sensitive: SSN, A-numbers) | Encryption at rest, auto-purge 30d, zero-retention LLM tier, no logging of doc contents to provider training endpoints |
| DeepSeek OCR accuracy drops on poor scans | Confidence threshold + fallback to Claude vision; manual review queue for low-confidence docs |
| D1 hits scale ceiling | Drizzle schema portable to Postgres (Neon/Supabase + Hyperdrive) when needed |
| Reddit traffic doesn't convert | Validate first (see §13); pivot wedge if conversion <5% |

---

## 12. Repo Layout

```
immigration-copilot/
├── design/                    # this doc lives here
├── frontend/                  # Next.js app
│   ├── app/
│   ├── components/
│   ├── lib/
│   └── package.json
├── worker/                    # Hono API + queue consumers
│   ├── src/
│   │   ├── api/               # HTTP routes
│   │   ├── queue/             # async consumers
│   │   ├── lib/
│   │   │   ├── deepseek.ts    # OCR client
│   │   │   ├── claude.ts      # analysis client (via AI Gateway)
│   │   │   └── r2.ts
│   │   └── index.ts
│   ├── drizzle/               # migrations
│   ├── schema.ts              # Drizzle table defs
│   ├── wrangler.toml
│   └── package.json
├── shared/                    # TS types, Zod schemas (used by both)
│   ├── schemas/
│   │   ├── document-analysis.ts   # the contract for LLM output
│   │   └── api.ts
│   └── package.json
├── data/                      # hand-curated YAML
│   ├── case_templates/
│   ├── document_schemas/
│   └── faq.yaml
├── eval/                      # 50-doc accuracy eval set
│   ├── samples/               # redacted PDFs
│   ├── ground_truth/          # hand-labeled JSON
│   └── run-eval.ts
├── .github/workflows/         # CI: test, deploy on main
└── README.md
```

Use **pnpm workspaces** to share `shared/` between `frontend/` and `worker/`.

---

## 13. Pre-Build Validation (do this BEFORE coding)

Before writing v1 code, validate the wedge:

1. Find 10 people on Reddit who posted RFEs in the last 30 days
2. Manually analyze their docs (use Claude vision yourself) and DM them a free summary
3. Ask: *"Would you have paid $19 for this?"*

**Decision gate:**
- ≥7/10 yes → build the MVP
- 4–6/10 yes → adjust pricing or scope, re-test
- ≤3/10 yes → wedge is wrong, pivot before building

In parallel, run the **OCR vs. vision-only test:**
- 5 real RFE/I-797 PDFs (redacted)
- Pipeline A: DeepSeek OCR → Claude analysis
- Pipeline B: Claude Sonnet 4.6 vision direct (skip OCR)
- Compare accuracy and cost

If B is ≥90% as accurate, **skip OCR entirely** and remove DeepSeek from the architecture. Decision must be made before writing the queue consumer.

---

## 14. v1 Build Plan (3 weeks)

### Week 0 — Validation (no code)
- Reddit DMs (10 RFE samples)
- OCR-vs-vision accuracy test
- Hand-curate `data/document_schemas/rfe.yaml` and `data/case_templates/i129_h1b.yaml`
- Build 50-document eval set with ground truth

### Week 1 — Backend skeleton
- Wrangler + Hono + Drizzle setup
- D1 schema, R2 bucket, KV namespace, Queue
- Auth: Better Auth + Resend email magic links
- Endpoints: `POST /api/documents`, `GET /api/documents/:id`
- Queue consumer: R2 → DeepSeek OCR → Claude → D1
- Run eval: must hit ≥90% deadline accuracy

### Week 2 — Frontend
- Next.js + Tailwind + shadcn/ui on Pages
- Upload UI with progress
- Result page: summary, deadlines (calendar export), actions, citations
- Stripe Checkout integration
- Bilingual EN/中文 (i18n via next-intl)

### Week 3 — Polish & launch
- Disclaimer pages, ToS, privacy policy (lawyer review)
- Encryption-at-rest verification
- 30-day auto-purge cron Worker
- Federal Register / PDF-hash diff cron
- Soft launch on r/immigration

---

## 15. Decisions Locked

- **Stack:** Cloudflare (Pages, Workers, D1, R2, KV, Queues, AI Gateway)
- **ORM:** Drizzle (free, portable to Postgres)
- **OCR:** DeepSeek OCR API (pending validation in §13)
- **LLM:** Claude Sonnet 4.6 via AI Gateway
- **Auth:** Better Auth
- **Wedge:** H1B → EB2/EB3
- **MVP feature:** Document Analyzer only
- **Pricing:** $19/doc, $39/3-pack, free preview
- **Repo:** GitHub monorepo, pnpm workspaces

---

## 16. Open Questions

- [ ] DeepSeek OCR vs. Claude vision-only — answer in Week 0
- [ ] Lawyer advisor for ToS review — find one before launch
- [ ] Stripe vs. Lemon Squeezy (MoR for international tax simplification)
- [ ] Custom domain + email setup (Cloudflare Email Routing?)
- [ ] Initial document types: confirm RFE/NOID/I-797/denial/receipt is the right starting set, or narrow further to just RFE for v1.0
