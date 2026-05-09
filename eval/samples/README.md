# Eval samples

Drop redacted USCIS document PDFs in this folder. Aim for **5–10** to
start, expanded to **50** before launch (the design's full eval set).

## Coverage targets (v1)

| Type     | Count | Notes                                 |
|----------|-------|---------------------------------------|
| RFE      | 3+    | The most common — prioritize          |
| NOID     | 1+    | Notice of Intent to Deny              |
| I-797    | 2+    | Receipt / approval notice variants    |
| Denial   | 1+    | Final denial letter                   |
| Receipt  | 1+    | I-797C receipt                        |

## Where to source redacted samples

- **r/USCIS, r/h1b, r/immigration** — many users post screenshots/PDFs of
  RFEs and notices when asking for help. DM users to ask for full PDFs;
  redact yourself before saving.
- **AILA member archives** (if you have access)
- **Immigration lawyer blog posts** — many publish redacted examples
- **Your own documents** if applicable

## Redaction workflow

### 1. Redact in Preview / Acrobat / pdftk

Black out **all** of the following:

| What                                | Why                              |
|-------------------------------------|----------------------------------|
| Full names                          | direct PII                       |
| A-numbers (e.g. `A123456789`)       | direct PII                       |
| SSN                                 | direct PII                       |
| Receipt numbers (e.g. `EAC2412...`) | direct PII (even though synthetic-looking) |
| USCIS Online Account Numbers        | direct PII                       |
| Mailing addresses                   | direct PII                       |
| Phone numbers                       | direct PII                       |
| Personal email addresses            | direct PII                       |
| Employer name                       | de-anonymizing                   |
| Date of birth                       | direct PII                       |

Keep:
- Document structure, headers, dates of issue, response deadlines
- Requested-evidence language
- Reasoning / legal citations
- Form numbers, case type indicators

### 2. CRITICAL: use real redaction, not annotation

In Preview/Acrobat, the **black box drawing tool only hides text visually** —
the underlying text layer remains and can be extracted with `pdftotext` or
copy/paste. You must use the actual **redaction tool**:

- **Acrobat Pro:** Tools → Redact → "Apply Redactions" (this re-flattens the
  PDF and removes the text layer for redacted regions)
- **macOS Preview:** does NOT support real redaction. Use Acrobat or `pdftk`.
- **Free CLI option:** `qpdf --linearize input.pdf output.pdf` after using
  Acrobat's redact-then-flatten flow.

### 3. Verify with the PII scanner

We ship a scanner that text-extracts your redacted PDF and looks for common
PII patterns:

```bash
cd ~/immigration-copilot/eval
npm run scan                        # scans all *.pdf in samples/
npm run scan path/to/single.pdf     # one file
```

The scanner catches:
- SSN (`xxx-xx-xxxx`)
- A-numbers (`A12345678[9]`)
- USCIS receipt numbers (`EAC/MSC/WAC/NBC/LIN/SRC/IOE/YSC + 10 digits`)
- USCIS Online Account Numbers (12-digit)
- Email addresses (USCIS official addresses are ignored)
- Phone numbers (USCIS contact center number is ignored)
- Dates of birth (mm/dd/yyyy format — flagged for manual confirmation)

It will **not** catch:
- Names, addresses, employer names — these need manual review

Exit code is non-zero if any pattern matched, so you can use it as a
pre-commit gate.

### 4. Filenames

Use descriptive but non-identifying names:

```
rfe-eb2-degree-evaluation.pdf
i797-h1b-approval.pdf
noid-i140-ability-to-pay.pdf
denial-i485-medical-deficiency.pdf
receipt-i129-h1b.pdf
```

## Important

- This folder is **gitignored**. Samples never get committed.
- If `npm run scan` returns findings, **redact again**. Do not skip.
- If you only have visual-redaction (annotation) PDFs, run them through
  Acrobat's "Sanitize Document" or a flatten-to-image tool before saving here.
