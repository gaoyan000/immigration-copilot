# Document Analyzer — OCR vs. Vision Eval

Decides whether v1 needs a separate OCR step (DeepSeek) or whether
Claude Sonnet 4.6 vision-direct is accurate enough to skip OCR entirely.

## What it measures

Per sample PDF:
- **document_type** — RFE / NOID / I-797 / denial / receipt / other
- **case_number** — exact match
- **deadlines** — date precision & recall
- **required_actions** — token-level Jaccard overlap
- Latency (ms) and cost (USD) per pipeline

## Setup

1. **Install Node.js 20.11+** and dependencies:
   ```bash
   cd ~/immigration-copilot/eval
   npm install
   ```

2. **Configure secrets:**
   ```bash
   cp .env.example .env
   # edit .env and set ANTHROPIC_API_KEY
   # leave DEEPSEEK_API_KEY empty if you only want Pipeline B
   ```

3. **Add samples:** drop 5–10 redacted USCIS PDFs into `samples/`. See
   [samples/README.md](samples/README.md) for sourcing guidance.

4. **Add ground truth:** for each `samples/foo.pdf` create
   `ground_truth/foo.json` matching the `AnalysisSchema` in
   `run-eval.ts`. Without ground truth the harness still runs but
   only reports latency + cost (no accuracy).

## Run

```bash
npm run eval
```

Per-sample results print to stdout; full structured results land in
`results/eval-<timestamp>.json`.

## Decision rule

Per the [v1 design](../design/v1-design.md) §13:

- If **Pipeline B** doc_type accuracy ≥ 0.9 AND deadline recall ≥ 0.9
  AND its accuracy is within 5pp of Pipeline A → **drop OCR** from
  the architecture and go single-call vision in v1.
- Otherwise keep DeepSeek OCR in the pipeline.

## Notes

- **PII:** sample PDFs are real USCIS documents. `samples/*.pdf` and
  `ground_truth/*.json` are gitignored. Do not commit them.
- **DeepSeek OCR endpoint:** the request schema in `runDeepseekOcr`
  is best-effort. Verify against DeepSeek's current docs before
  trusting Pipeline A numbers.
- **Cost figures:** Sonnet 4.6 list pricing ($3/$15 per Mtok). DeepSeek
  OCR cost is set to $0 until pricing is confirmed.
