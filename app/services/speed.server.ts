// Handles actions for both the dashboard and /app/api.
import { randomUUID } from "node:crypto";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import { editsThemeCode, oneClickFixes, recommendedFixes, type FixId } from "../fixes";
import { runPageSpeed, type Audit, type Metric, type Strategy } from "./pagespeed.server";
import { getStoreInfo } from "./theme.server";
import { applyPlan, findLcpImage, planFixes, type FixReport } from "./optimizer.server";
import { EMBED_LABEL } from "./head-config.server";

export const STRATEGIES: Strategy[] = ["mobile", "desktop"];

export interface SpeedTestData {
  id: string;
  url: string;
  strategy: Strategy;
  score: number;
  createdAt: string;
  metrics: Metric[];
  audits: Audit[];
}

// The mobile and desktop results of one test run. Older runs may have only one device.
export interface SpeedBatch {
  id: string;
  url: string;
  createdAt: string;
  mobile: SpeedTestData | null;
  desktop: SpeedTestData | null;
}

export type IntentResult = {
  intent: string;
  ok: boolean;
  error?: string;
  batchId?: string;
  scores?: Partial<Record<Strategy, number>>;
  reports?: FixReport[];
  changedFiles?: string[];
  fixes?: FixId[];
};

// Public apps may edit theme code only after Shopify grants the write_themes exemption.
// Set THEME_WRITE_ENABLED=true in .env once it is approved.
export function themeWriteEnabled() {
  return process.env.THEME_WRITE_ENABLED === "true";
}

type TestRow = NonNullable<Awaited<ReturnType<typeof prisma.speedTest.findFirst>>>;

export function parseTest(test: TestRow | null): SpeedTestData | null {
  if (!test) return null;
  return {
    id: test.id,
    url: test.url,
    strategy: test.strategy as Strategy,
    score: test.score,
    createdAt: test.createdAt.toISOString(),
    metrics: JSON.parse(test.metrics),
    audits: JSON.parse(test.audits),
  };
}

// Loads every device result that ran together with `test`.
export async function batchOf(shop: string, test: TestRow | null): Promise<SpeedBatch | null> {
  if (!test) return null;
  const rows = test.batchId
    ? await prisma.speedTest.findMany({ where: { shop, batchId: test.batchId } })
    : [test];
  const pick = (s: Strategy) => parseTest(rows.find((r) => r.strategy === s) ?? null);
  return {
    id: test.batchId ?? test.id,
    url: test.url,
    createdAt: test.createdAt.toISOString(),
    mobile: pick("mobile"),
    desktop: pick("desktop"),
  };
}

export function batchTests(batch: SpeedBatch): SpeedTestData[] {
  return [batch.mobile, batch.desktop].filter((t): t is SpeedTestData => !!t);
}

// Latest runs, newest first: one entry per batch.
export async function recentBatches(shop: string, count: number) {
  const rows = await prisma.speedTest.findMany({
    where: { shop },
    orderBy: { createdAt: "desc" },
    take: count * 2 + 2,
  });
  const seen = new Set<string>();
  const batches: SpeedBatch[] = [];
  for (const row of rows) {
    const key = row.batchId ?? row.id;
    if (seen.has(key)) continue;
    seen.add(key);
    batches.push((await batchOf(shop, row))!);
    if (batches.length === count) break;
  }
  return batches;
}

export function recommendedFor(test: SpeedTestData): FixId[] {
  const failing = test.audits
    .filter((a) => a.score !== null && a.score < 0.9)
    .map((a) => a.id);
  // preload-lcp only when LCP is poor and an image was found; a failing audit alone isn't enough.
  const ids: FixId[] = recommendedFixes(failing).filter((id) => id !== "preload-lcp");
  const lcp = test.metrics.find((m) => m.id === "largest-contentful-paint");
  if ((lcp?.score ?? 1) < 0.9 && findLcpImage(test.audits)) ids.push("preload-lcp");
  return ids;
}

// A fix is recommended when either device needs it.
export function recommendedForBatch(batch: SpeedBatch): FixId[] {
  return [...new Set(batchTests(batch).flatMap(recommendedFor))];
}

// Tests mobile and desktop at the same time and saves them as one batch.
async function runBatch(shop: string, url: string) {
  const results = await Promise.all(STRATEGIES.map((s) => runPageSpeed(url, s)));
  const batchId = randomUUID();
  await prisma.speedTest.createMany({
    data: results.map((r) => ({
      shop,
      batchId,
      url: r.url,
      strategy: r.strategy,
      score: r.score,
      metrics: JSON.stringify(r.metrics),
      audits: JSON.stringify(r.audits),
    })),
  });
  return {
    batchId,
    scores: Object.fromEntries(results.map((r) => [r.strategy, r.score])) as Record<Strategy, number>,
  };
}

async function findBatch(shop: string, batchId: string) {
  const test = await prisma.speedTest.findFirst({
    where: { shop, OR: [{ batchId }, { id: batchId }] },
  });
  return batchOf(shop, test);
}

export async function handleIntent(
  admin: AdminApiContext,
  shop: string,
  body: any,
): Promise<IntentResult> {
  try {
    if (body.intent === "test") {
      const { batchId, scores } = await runBatch(shop, body.url);
      return { intent: "test", ok: true, batchId, scores };
    }

    if (["preview", "apply", "optimize"].includes(body.intent)) {
      const store = await getStoreInfo(admin);
      const batch = await findBatch(shop, body.batchId);
      // One-click always runs on the live (MAIN) theme.
      const theme =
        body.intent === "optimize"
          ? store.themes.find((t) => t.role === "MAIN")
          : store.themes.find((t) => t.id === body.themeId);
      if (!theme || !batch) throw new Error("Theme or speed test not found.");

      const themeWrite = themeWriteEnabled();
      const fixes: FixId[] =
        body.intent === "optimize"
          ? oneClickFixes(recommendedForBatch(batch), themeWrite)
          : body.intent === "preview"
            ? // Preview only reads theme files, so every fix can be previewed without the exemption.
              (body.fixes as FixId[])
            : (body.fixes as FixId[]).filter((id) => themeWrite || !editsThemeCode(id));
      if (!fixes.length) {
        return { intent: body.intent, ok: true, reports: [], changedFiles: [], fixes };
      }

      const tests = batchTests(batch);
      const plan = await planFixes(admin, theme.id, {
        fixes,
        tests: tests.map((t) => ({ strategy: t.strategy, audits: t.audits })),
        testedUrl: batch.url,
        storeUrl: store.storeUrl,
      });
      if (body.intent !== "preview") {
        await applyPlan(admin, shop, theme, plan, tests[0].id);
      }
      return {
        intent: body.intent,
        ok: true,
        reports: plan.reports,
        changedFiles: [
          ...plan.changes.map((c) => c.filename),
          ...(plan.head ? [EMBED_LABEL] : []),
        ],
        fixes,
      };
    }

    throw new Error("Unknown action");
  } catch (error) {
    console.error(`[speed] ${body?.intent} failed for ${shop}:`, error);
    return {
      intent: body?.intent,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// Before/after results (both devices) of the most recent optimization.
export async function lastOptimization(shop: string) {
  const opt = await prisma.optimization.findFirst({
    where: { shop, rolledBack: false },
    orderBy: { createdAt: "desc" },
  });
  if (!opt?.speedTestId) return null;
  const beforeRow = await prisma.speedTest.findFirst({ where: { id: opt.speedTestId, shop } });
  const before = await batchOf(shop, beforeRow);
  if (!beforeRow || !before) return null;
  const afterRow = await prisma.speedTest.findFirst({
    where: {
      shop,
      url: beforeRow.url,
      createdAt: { gt: opt.createdAt },
      // A both-device run, or a single run on the same device as before.
      OR: [{ batchId: { not: null } }, { strategy: beforeRow.strategy }],
    },
    orderBy: { createdAt: "desc" },
  });
  return {
    id: opt.id,
    themeName: opt.themeName,
    createdAt: opt.createdAt.toISOString(),
    fixes: (JSON.parse(opt.fixes) as FixReport[]).filter((f) => f.files.length).map((f) => f.title),
    before,
    after: await batchOf(shop, afterRow),
  };
}
