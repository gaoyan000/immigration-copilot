/**
 * PII scanner for redacted sample PDFs.
 *
 * Extracts text from each PDF and searches for common PII patterns
 * (SSN, A-number, USCIS receipt #, phone, email). Exits non-zero if
 * anything matches — use as a gate before committing samples.
 *
 * Names, addresses, and employer names are NOT pattern-detectable;
 * those must be redacted manually before running this scanner.
 *
 * Usage:
 *   npm run scan                    # scans all *.pdf in samples/
 *   npm run scan path/to/file.pdf   # scan a single file
 */

import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLES_DIR = path.resolve(__dirname, "..", "samples");

interface Pattern {
  name: string;
  regex: RegExp;
  // false positives we explicitly tolerate
  ignore?: RegExp;
}

const PATTERNS: Pattern[] = [
  {
    name: "SSN",
    regex: /\b\d{3}-\d{2}-\d{4}\b/g,
  },
  {
    name: "A-Number (Alien Registration)",
    // A followed by 8 or 9 digits, optionally with leading zero or dash
    regex: /\bA[-\s]?\d{8,9}\b/g,
  },
  {
    name: "USCIS Receipt Number",
    // Three letters (service center code) + 10 digits, e.g. EAC2412345678
    // Service centers: EAC, MSC, WAC, NBC, LIN, SRC, IOE, YSC
    regex: /\b(?:EAC|MSC|WAC|NBC|LIN|SRC|IOE|YSC)\d{10}\b/g,
  },
  {
    name: "USCIS Online Account Number",
    // 12-digit OAN, often labeled "USCIS Online Account Number"
    regex: /\b\d{12}\b/g,
  },
  {
    name: "Email",
    regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    // ignore obvious USCIS official addresses
    ignore: /@(?:uscis\.dhs\.gov|dhs\.gov|state\.gov)$/i,
  },
  {
    name: "Phone",
    // North American formats: (xxx) xxx-xxxx, xxx-xxx-xxxx, +1 ...
    regex: /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g,
    // ignore the USCIS contact center number
    ignore: /800[-.\s]?375[-.\s]?5283/,
  },
  {
    name: "Date of Birth (mm/dd/yyyy)",
    // any date — we'll flag and let user confirm; many notices contain DOB
    regex: /\b(?:0[1-9]|1[0-2])\/(?:0[1-9]|[12]\d|3[01])\/(?:19|20)\d{2}\b/g,
  },
];

interface Finding {
  pattern: string;
  match: string;
  context: string;
  page?: number;
}

async function extractTextByPage(pdfPath: string): Promise<{ page: number; text: string }[]> {
  const buffer = await readFile(pdfPath);
  const doc = await getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
  }).promise;
  const pages: { page: number; text: string }[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const text = content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ");
    pages.push({ page: i, text });
  }
  return pages;
}

function scanText(text: string, page: number): Finding[] {
  const findings: Finding[] = [];
  for (const pattern of PATTERNS) {
    pattern.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.regex.exec(text)) !== null) {
      const value = match[0];
      if (pattern.ignore?.test(value)) continue;
      const start = Math.max(0, match.index - 30);
      const end = Math.min(text.length, match.index + value.length + 30);
      const context = text.slice(start, end).replace(/\s+/g, " ").trim();
      findings.push({
        pattern: pattern.name,
        match: value,
        context: `...${context}...`,
        page,
      });
    }
  }
  return findings;
}

async function scanFile(pdfPath: string): Promise<Finding[]> {
  const pages = await extractTextByPage(pdfPath);
  const findings: Finding[] = [];
  for (const { page, text } of pages) {
    findings.push(...scanText(text, page));
  }
  return findings;
}

function printFile(pdfPath: string, findings: Finding[]) {
  const rel = path.relative(process.cwd(), pdfPath);
  if (findings.length === 0) {
    console.log(`OK ${rel}`);
    return;
  }
  console.log(`\nFOUND ${findings.length} potential PII match(es) in ${rel}:`);
  for (const f of findings) {
    console.log(`  [p.${f.page}] ${f.pattern}: ${f.match}`);
    console.log(`           ${f.context}`);
  }
}

async function main() {
  const argPath = process.argv[2];
  let files: string[];

  if (argPath) {
    files = [path.resolve(argPath)];
  } else {
    try {
      files = (await readdir(SAMPLES_DIR))
        .filter((f) => /\.pdf$/i.test(f))
        .map((f) => path.join(SAMPLES_DIR, f));
    } catch {
      console.error(`Could not read ${SAMPLES_DIR}`);
      process.exit(1);
    }
  }

  if (files.length === 0) {
    console.log(`No PDFs to scan in ${SAMPLES_DIR}`);
    return;
  }

  console.log(`Scanning ${files.length} file(s) for PII patterns...\n`);

  let totalFindings = 0;
  for (const file of files) {
    try {
      const findings = await scanFile(file);
      printFile(file, findings);
      totalFindings += findings.length;
    } catch (err) {
      console.error(`ERROR reading ${file}: ${err instanceof Error ? err.message : err}`);
      totalFindings += 1;
    }
  }

  console.log(`\n${totalFindings === 0 ? "Clean." : `${totalFindings} potential PII match(es) across all files.`}`);
  console.log(
    "\nReminder: this scanner only catches structured patterns. Names, addresses,",
  );
  console.log(
    "and employer names must still be redacted manually before saving.",
  );

  process.exit(totalFindings === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
