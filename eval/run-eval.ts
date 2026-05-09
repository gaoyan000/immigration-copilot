/**
 * OCR-vs-vision validation eval for the Document Analyzer pipeline.
 *
 * Runs each PDF in samples/ through two pipelines:
 *   A) DeepSeek OCR -> Claude Sonnet (text-only analysis)
 *   B) Claude Sonnet vision direct (PDF in, structured JSON out)
 *
 * Compares structured output against ground_truth/*.json.
 * Reports per-doc accuracy, latency, cost, and aggregate summary.
 *
 * See README.md for setup.
 */

import Anthropic from "@anthropic-ai/sdk";
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLES_DIR = path.join(__dirname, "samples");
const GROUND_TRUTH_DIR = path.join(__dirname, "ground_truth");
const RESULTS_DIR = path.join(__dirname, "results");

const CLAUDE_MODEL = process.env.CLAUDE_MODEL ?? "claude-sonnet-4-6";
const DEEPSEEK_OCR_MODEL = process.env.DEEPSEEK_OCR_MODEL ?? "deepseek-ocr";

// Sonnet 4.6 list pricing per million tokens
const SONNET_INPUT_USD_PER_MTOK = 3;
const SONNET_OUTPUT_USD_PER_MTOK = 15;

// ----- Shared structured output schema -------------------------------------

const AnalysisSchema = z.object({
  document_type: z.enum(["RFE", "NOID", "I-797", "denial", "receipt", "other"]),
  case_number: z.string().nullable(),
  deadlines: z.array(
    z.object({
      date: z.string().describe("ISO 8601 date YYYY-MM-DD"),
      description: z.string(),
    }),
  ),
  required_actions: z.array(z.string()),
  summary: z.string(),
});
type Analysis = z.infer<typeof AnalysisSchema>;

const SYSTEM_PROMPT = `You analyze USCIS immigration documents and extract structured information.
You do NOT provide legal advice. You only extract facts present in the document.
If a field is not present, use null or an empty array.`;

const USER_PROMPT = `Extract structured information from this USCIS document.

Respond with ONLY a JSON object matching this exact schema:
{
  "document_type": "RFE" | "NOID" | "I-797" | "denial" | "receipt" | "other",
  "case_number": string | null,
  "deadlines": [{ "date": "YYYY-MM-DD", "description": string }],
  "required_actions": [string],
  "summary": string  // 1-2 sentence plain-language summary
}

Do not include any prose outside the JSON.`;

// ----- Pipeline result shape -----------------------------------------------

interface PipelineResult {
  pipeline: "A_ocr_plus_claude" | "B_vision_only";
  sample: string;
  result: Analysis | null;
  error: string | null;
  latencyMs: number;
  costUsd: number;
}

// ----- Pipeline B: Claude vision direct ------------------------------------

async function pipelineB_visionOnly(
  pdfPath: string,
  anthropic: Anthropic,
): Promise<PipelineResult> {
  const sample = path.basename(pdfPath);
  const start = Date.now();
  try {
    const pdfBytes = await readFile(pdfPath);
    const pdfBase64 = pdfBytes.toString("base64");

    const response = await anthropic.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: 1024,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "document",
              source: {
                type: "base64",
                media_type: "application/pdf",
                data: pdfBase64,
              },
            },
            { type: "text", text: USER_PROMPT },
          ],
        },
      ],
    });

    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");

    const result = AnalysisSchema.parse(extractJson(text));

    const costUsd =
      (response.usage.input_tokens * SONNET_INPUT_USD_PER_MTOK +
        response.usage.output_tokens * SONNET_OUTPUT_USD_PER_MTOK) /
      1_000_000;

    return {
      pipeline: "B_vision_only",
      sample,
      result,
      error: null,
      latencyMs: Date.now() - start,
      costUsd,
    };
  } catch (err) {
    return {
      pipeline: "B_vision_only",
      sample,
      result: null,
      error: err instanceof Error ? err.message : String(err),
      latencyMs: Date.now() - start,
      costUsd: 0,
    };
  }
}

// ----- Pipeline A: DeepSeek OCR + Claude analysis --------------------------
//
// NOTE: DeepSeek's hosted OCR endpoint specifics need confirmation.
// This is a best-effort scaffold using their OpenAI-compatible chat
// completions API at https://api.deepseek.com/v1/chat/completions with the
// `deepseek-ocr` model and an image input. If the endpoint differs, swap
// the request body in `runDeepseekOcr` below.
//
// To enable: set DEEPSEEK_API_KEY in .env. Until then, this pipeline
// returns an error so Pipeline B still runs.

async function runDeepseekOcr(
  pdfPath: string,
  apiKey: string,
): Promise<{ text: string; costUsd: number }> {
  // DeepSeek OCR expects images, so we'd convert PDF pages to images here.
  // Deferring conversion until the API contract is locked.
  // For now: send the PDF base64 as a generic file input and let user
  // patch this once they confirm DeepSeek's exact request schema.

  const pdfBase64 = (await readFile(pdfPath)).toString("base64");

  const res = await fetch("https://api.deepseek.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: DEEPSEEK_OCR_MODEL,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: `data:application/pdf;base64,${pdfBase64}` },
            },
            { type: "text", text: "Transcribe all text from this document verbatim." },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    throw new Error(`DeepSeek OCR ${res.status}: ${await res.text()}`);
  }

  const json = (await res.json()) as {
    choices: { message: { content: string } }[];
    usage?: { prompt_tokens: number; completion_tokens: number };
  };
  const text = json.choices[0]?.message?.content ?? "";

  // DeepSeek pricing TBD — leave at 0 until confirmed.
  return { text, costUsd: 0 };
}

async function pipelineA_ocrPlusClaude(
  pdfPath: string,
  anthropic: Anthropic,
  deepseekKey: string | undefined,
): Promise<PipelineResult> {
  const sample = path.basename(pdfPath);
  const start = Date.now();

  if (!deepseekKey) {
    return {
      pipeline: "A_ocr_plus_claude",
      sample,
      result: null,
      error: "DEEPSEEK_API_KEY not set; skipping Pipeline A",
      latencyMs: 0,
      costUsd: 0,
    };
  }

  try {
    const ocr = await runDeepseekOcr(pdfPath, deepseekKey);

    const response = await anthropic.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: 1024,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: `${USER_PROMPT}\n\nDocument text:\n\n${ocr.text}` },
          ],
        },
      ],
    });

    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");

    const result = AnalysisSchema.parse(extractJson(text));

    const claudeCost =
      (response.usage.input_tokens * SONNET_INPUT_USD_PER_MTOK +
        response.usage.output_tokens * SONNET_OUTPUT_USD_PER_MTOK) /
      1_000_000;

    return {
      pipeline: "A_ocr_plus_claude",
      sample,
      result,
      error: null,
      latencyMs: Date.now() - start,
      costUsd: claudeCost + ocr.costUsd,
    };
  } catch (err) {
    return {
      pipeline: "A_ocr_plus_claude",
      sample,
      result: null,
      error: err instanceof Error ? err.message : String(err),
      latencyMs: Date.now() - start,
      costUsd: 0,
    };
  }
}

// ----- Helpers --------------------------------------------------------------

function extractJson(text: string): unknown {
  // strip markdown fences if Claude wrapped its output
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = (fenced ? fenced[1] : text).trim();
  return JSON.parse(raw);
}

// ----- Scoring --------------------------------------------------------------

interface Score {
  doc_type_correct: boolean;
  case_number_correct: boolean;
  deadlines_recall: number;
  deadlines_precision: number;
  actions_overlap: number;
}

function score(predicted: Analysis, truth: Analysis): Score {
  const truthDates = new Set(truth.deadlines.map((d) => d.date));
  const predDates = new Set(predicted.deadlines.map((d) => d.date));
  const tp = [...predDates].filter((d) => truthDates.has(d)).length;

  const truthActions = new Set(truth.required_actions.flatMap(tokenize));
  const predActions = new Set(predicted.required_actions.flatMap(tokenize));
  const intersection = [...predActions].filter((t) => truthActions.has(t)).length;
  const union = new Set([...predActions, ...truthActions]).size;

  return {
    doc_type_correct: predicted.document_type === truth.document_type,
    case_number_correct: predicted.case_number === truth.case_number,
    deadlines_recall: truthDates.size === 0 ? 1 : tp / truthDates.size,
    deadlines_precision: predDates.size === 0 ? 1 : tp / predDates.size,
    actions_overlap: union === 0 ? 1 : intersection / union,
  };
}

function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .split(/\W+/)
    .filter((t) => t.length > 3);
}

// ----- Reporting ------------------------------------------------------------

function printPipelineSummary(label: string, results: PipelineResult[], scores: Score[]) {
  const ok = results.filter((r) => !r.error);
  const failures = results.length - ok.length;
  const avgLatency = ok.length === 0 ? 0 : ok.reduce((s, r) => s + r.latencyMs, 0) / ok.length;
  const totalCost = ok.reduce((s, r) => s + r.costUsd, 0);

  console.log(`\n  ${label}`);
  console.log(`    runs:           ${ok.length} ok / ${failures} failed`);
  console.log(`    avg latency:    ${avgLatency.toFixed(0)} ms`);
  console.log(`    total cost:     $${totalCost.toFixed(4)}`);

  if (scores.length > 0) {
    const avg = (key: keyof Score) =>
      scores.reduce((s, x) => s + Number(x[key]), 0) / scores.length;
    console.log(`    doc_type acc:   ${avg("doc_type_correct").toFixed(2)}`);
    console.log(`    case_num acc:   ${avg("case_number_correct").toFixed(2)}`);
    console.log(`    deadline recall:${avg("deadlines_recall").toFixed(2)}`);
    console.log(`    deadline prec:  ${avg("deadlines_precision").toFixed(2)}`);
    console.log(`    action overlap: ${avg("actions_overlap").toFixed(2)}`);
  }
}

// ----- Main -----------------------------------------------------------------

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY not set. Copy .env.example to .env and fill in.");
    process.exit(1);
  }

  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const deepseekKey = process.env.DEEPSEEK_API_KEY || undefined;

  const samples = (await readdir(SAMPLES_DIR))
    .filter((f) => /\.pdf$/i.test(f))
    .sort();

  if (samples.length === 0) {
    console.error(`No PDF samples in ${SAMPLES_DIR}. See samples/README.md.`);
    process.exit(1);
  }

  console.log(`Running eval on ${samples.length} samples (model: ${CLAUDE_MODEL})\n`);
  await mkdir(RESULTS_DIR, { recursive: true });

  const allResults: PipelineResult[] = [];
  const aScores: Score[] = [];
  const bScores: Score[] = [];

  for (const sample of samples) {
    const pdfPath = path.join(SAMPLES_DIR, sample);
    process.stdout.write(`-- ${sample}\n`);

    const [a, b] = await Promise.all([
      pipelineA_ocrPlusClaude(pdfPath, anthropic, deepseekKey),
      pipelineB_visionOnly(pdfPath, anthropic),
    ]);
    allResults.push(a, b);

    const truthPath = path.join(GROUND_TRUTH_DIR, sample.replace(/\.pdf$/i, ".json"));
    let truth: Analysis | null = null;
    try {
      truth = AnalysisSchema.parse(JSON.parse(await readFile(truthPath, "utf8")));
    } catch {
      console.log(`   (no ground truth, scoring skipped)`);
    }

    for (const r of [a, b]) {
      if (r.error) {
        console.log(`   ${r.pipeline}: ERROR ${r.error}`);
        continue;
      }
      console.log(
        `   ${r.pipeline}: ${r.latencyMs}ms, $${r.costUsd.toFixed(4)}`,
      );
      if (truth && r.result) {
        const s = score(r.result, truth);
        (r.pipeline === "A_ocr_plus_claude" ? aScores : bScores).push(s);
        console.log(
          `     doc_type=${s.doc_type_correct ? "ok" : "X"}` +
            ` case_num=${s.case_number_correct ? "ok" : "X"}` +
            ` deadline_recall=${s.deadlines_recall.toFixed(2)}` +
            ` action_overlap=${s.actions_overlap.toFixed(2)}`,
        );
      }
    }
  }

  console.log("\n=== Summary ===");
  printPipelineSummary(
    "Pipeline A (DeepSeek OCR + Claude)",
    allResults.filter((r) => r.pipeline === "A_ocr_plus_claude"),
    aScores,
  );
  printPipelineSummary(
    "Pipeline B (Claude vision-only)",
    allResults.filter((r) => r.pipeline === "B_vision_only"),
    bScores,
  );

  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, "-");
  await writeFile(
    path.join(RESULTS_DIR, `eval-${stamp}.json`),
    JSON.stringify(allResults, null, 2),
  );
  console.log(`\nFull results written to results/eval-${stamp}.json`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
