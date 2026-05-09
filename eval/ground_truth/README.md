# Ground truth labels

For each PDF in `samples/`, create a matching JSON file here with the
**hand-labeled correct answer**.

## Naming

`samples/rfe-eb2-degree-evaluation.pdf` → `ground_truth/rfe-eb2-degree-evaluation.json`

## Schema

Must match `AnalysisSchema` in `../run-eval.ts`:

```json
{
  "document_type": "RFE",
  "case_number": "EAC2412345678",
  "deadlines": [
    {
      "date": "2026-08-12",
      "description": "Response to RFE due"
    }
  ],
  "required_actions": [
    "Submit advanced degree evaluation from credential service",
    "Provide letter from prior employer confirming role and dates"
  ],
  "summary": "USCIS requests additional evidence on the EB2 advanced degree qualification, with a response due in 87 days."
}
```

## Labeling guidance

- **document_type:** exactly one of `RFE`, `NOID`, `I-797`, `denial`, `receipt`, `other`
- **case_number:** as printed on the document, or `null` if not present
- **deadlines:** every action-required date — RFE response deadlines, biometrics
  appointments, interview dates. Use ISO `YYYY-MM-DD`.
- **required_actions:** list every distinct action the document asks for, in plain
  English. One action per array item. Don't include analysis, just what's literally requested.
- **summary:** 1–2 sentences. Plain English. No legal advice.

## Important

This folder is **gitignored** — labels may contain real PII even from
redacted PDFs.
