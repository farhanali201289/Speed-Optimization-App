import { useEffect, useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import { FIXES, editsThemeCode, oneClickFixes, type FixId } from "../fixes";
import type { Metric, Strategy } from "../services/pagespeed.server";
import { getStoreInfo } from "../services/theme.server";
import { embedActivationUrl, isEmbedEnabled } from "../services/head-config.server";
import {
  handleIntent,
  lastOptimization,
  recentBatches,
  recommendedForBatch,
  themeWriteEnabled,
  type IntentResult,
  type SpeedBatch,
} from "../services/speed.server";
import {
  ProgressRing,
  SPEED_UI_CSS,
  ScoreGauge,
  StepList,
  scoreColor,
  useStepProgress,
  type ProgressStep,
} from "../components/speed-ui";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [store, batches, lastRun] = await Promise.all([
    getStoreInfo(admin),
    recentBatches(session.shop, 2),
    lastOptimization(session.shop),
  ]);
  const [latest = null, previous = null] = batches;
  const liveTheme = store.themes.find((t) => t.role === "MAIN");

  return {
    store,
    latest,
    previous: previous && latest && previous.url === latest.url ? previous : null,
    recommended: latest ? recommendedForBatch(latest) : [],
    lastRun,
    embedEnabled: liveTheme ? await isEmbedEnabled(admin, liveTheme.id) : false,
    themeWrite: themeWriteEnabled(),
    embedUrl: embedActivationUrl(session.shop),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  return handleIntent(admin, session.shop, await request.json());
};

const STRATEGIES: Strategy[] = ["mobile", "desktop"];

const METRIC_SHORT: Record<string, string> = {
  "first-contentful-paint": "FCP",
  "largest-contentful-paint": "LCP",
  "total-blocking-time": "TBT",
  "cumulative-layout-shift": "CLS",
  "speed-index": "Speed Index",
};

const DEVICE: Record<Strategy, { icon: string; label: string }> = {
  mobile: { icon: "📱", label: "Mobile" },
  desktop: { icon: "🖥️", label: "Desktop" },
};

const BOOST_STEPS: ProgressStep[] = [
  { label: "Test current speed", detail: "Mobile and desktop PageSpeed tests run together", weight: 40, seconds: 55 },
  { label: "Apply safe fixes", detail: "On the live theme, every file backed up first", weight: 15, seconds: 12 },
  { label: "Re-test speed", detail: "Mobile and desktop again, to measure the gain", weight: 45, seconds: 60 },
];

const TEST_STEPS: ProgressStep[] = [
  { label: "Run PageSpeed tests", detail: "Mobile and desktop together, about a minute", weight: 1, seconds: 55 },
];

// Calls /app/api. App Bridge adds the session token to this fetch automatically.
async function callApi(body: object): Promise<IntentResult> {
  const res = await fetch("/app/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Server error ${res.status}`);
  const data: IntentResult = await res.json();
  if (!data.ok) throw new Error(data.error ?? "Something went wrong");
  return data;
}

function metric(metrics: Metric[] | undefined, id: string) {
  return metrics?.find((m) => m.id === id);
}

function MetricValue({ m }: { m: Metric | undefined }) {
  if (!m) return <span className="so-muted">—</span>;
  return (
    <span className="so-val">
      <span className="so-dot" style={{ background: scoreColor((m.score ?? 0) * 100) }} />
      {m.displayValue}
    </span>
  );
}

function Delta({ before, after }: { before?: number; after?: number }) {
  if (before == null || after == null) return null;
  const d = after - before;
  const cls = d > 0 ? "so-delta-up" : d < 0 ? "so-delta-down" : "so-delta-same";
  return <span className={`so-delta ${cls}`}>{d > 0 ? `+${d}` : d === 0 ? "±0" : d}</span>;
}

function deviceScores(scores?: Partial<Record<Strategy, number>>) {
  return STRATEGIES.filter((s) => scores?.[s] != null)
    .map((s) => `${DEVICE[s].label} ${scores![s]}`)
    .join(" · ");
}

// Before/after card for one device of the last optimization.
function CompareCard({ device, before, after }: { device: Strategy; before: SpeedBatch; after: SpeedBatch | null }) {
  const b = before[device];
  const a = after?.[device] ?? null;
  return (
    <div className="so-card">
      <div className="so-card-head">
        <span className="so-card-title">{DEVICE[device].icon} {DEVICE[device].label}</span>
        <Delta before={b?.score} after={a?.score} />
      </div>
      <div className="so-compare">
        <ScoreGauge score={b?.score} size={84} caption="Before" />
        <span className="so-arrow">→</span>
        <ScoreGauge score={a?.score} size={84} caption="After" />
      </div>
      {b || a ? (
        <table className="so-metrics">
          <thead>
            <tr><th>Metric</th><th>Before</th><th>After</th></tr>
          </thead>
          <tbody>
            {Object.entries(METRIC_SHORT).map(([id, label]) => (
              <tr key={id}>
                <td>{label}</td>
                <td><MetricValue m={metric(b?.metrics, id)} /></td>
                <td><MetricValue m={metric(a?.metrics, id)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="so-muted">This device wasn&apos;t tested in this run.</p>
      )}
    </div>
  );
}

export default function Dashboard() {
  const { store, latest, previous, recommended, lastRun, embedEnabled, embedUrl, themeWrite } =
    useLoaderData<typeof loader>();
  // Without Shopify's write_themes exemption only the app embed fixes can be applied.
  const allowed = (id: FixId) => themeWrite || !editsThemeCode(id);
  const selectable = recommended.filter(allowed);
  const shopify = useAppBridge();
  const revalidator = useRevalidator();

  const fixFetcher = useFetcher<IntentResult>();

  const liveTheme = store.themes.find((t) => t.role === "MAIN");
  const [url, setUrl] = useState(latest?.url ?? store.storeUrl);
  const [themeId, setThemeId] = useState(liveTheme?.id ?? store.themes[0]?.id ?? "");
  const [selected, setSelected] = useState<FixId[]>(selectable);

  // Running step of the one-click flow (-1 idle, BOOST_STEPS.length done) and of the test-only run.
  const [boostStep, setBoostStep] = useState(-1);
  const [testStep, setTestStep] = useState(-1);
  const [failed, setFailed] = useState("");
  const [noChanges, setNoChanges] = useState(false);
  const [lastScores, setLastScores] = useState("");

  useEffect(() => setSelected(selectable), [latest?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const boosting = boostStep >= 0 && boostStep < BOOST_STEPS.length && !failed;
  const testing = testStep === 0;
  const fixing = fixFetcher.state !== "idle";
  const busy = boosting || testing || fixing;
  const boostPercent = useStepProgress(BOOST_STEPS, boostStep, !!failed);
  const testPercent = useStepProgress(TEST_STEPS, testStep);

  useEffect(() => {
    const data = fixFetcher.data;
    if (fixFetcher.state !== "idle" || !data) return;
    if (!data.ok) shopify.toast.show(data.error ?? "Applying fixes failed", { isError: true });
    else if (data.intent === "apply") {
      shopify.toast.show("Fixes applied to the theme");
      revalidator.revalidate();
    }
  }, [fixFetcher.state, fixFetcher.data, shopify, revalidator]);

  const runFixes = (intent: "preview" | "apply") =>
    fixFetcher.submit(
      { intent, themeId, batchId: latest?.id ?? "", fixes: selected },
      { method: "POST", encType: "application/json" },
    );

  const toggleFix = (id: FixId, checked: boolean) =>
    setSelected((prev) => (checked ? [...prev, id] : prev.filter((f) => f !== id)));

  const runTest = async () => {
    setTestStep(0);
    try {
      const result = await callApi({ intent: "test", url });
      setTestStep(1);
      revalidator.revalidate();
      shopify.toast.show(`Speed test complete: ${deviceScores(result.scores)}`);
    } catch (error) {
      setTestStep(-1);
      shopify.toast.show(error instanceof Error ? error.message : String(error), { isError: true });
    }
  };

  // One click: test both devices -> low-risk fixes on the live theme -> re-test both devices.
  const boost = async () => {
    setFailed("");
    setNoChanges(false);
    try {
      setBoostStep(0);
      const before = await callApi({ intent: "test", url });

      setBoostStep(1);
      const optimized = await callApi({ intent: "optimize", batchId: before.batchId });
      if (!optimized.changedFiles?.length) {
        setNoChanges(true);
        setBoostStep(BOOST_STEPS.length);
        revalidator.revalidate();
        shopify.toast.show("Live theme is already optimized");
        return;
      }

      setBoostStep(2);
      // Give Shopify a moment to publish the theme change.
      await new Promise((r) => setTimeout(r, 5000));
      const after = await callApi({ intent: "test", url });

      setBoostStep(BOOST_STEPS.length);
      setLastScores(`${deviceScores(before.scores)} → ${deviceScores(after.scores)}`);
      revalidator.revalidate();
      shopify.toast.show(`Optimized: ${deviceScores(after.scores)}`);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error));
      revalidator.revalidate();
    }
  };

  const previewData = fixFetcher.data?.ok ? fixFetcher.data : null;
  const selectedTheme = store.themes.find((t) => t.id === themeId);
  const autoFixes = FIXES.filter((f) => oneClickFixes(recommended, themeWrite).includes(f.id));
  const showBoostProgress = boostStep >= 0;

  // Failing audits of either device, with the devices that flagged them.
  const issues = new Map<string, { title: string; value?: string; devices: Strategy[] }>();
  for (const device of STRATEGIES) {
    for (const a of latest?.[device]?.audits ?? []) {
      if (a.score === null || a.score >= 0.9) continue;
      const entry = issues.get(a.id) ?? { title: a.title, value: a.displayValue, devices: [] };
      entry.devices.push(device);
      issues.set(a.id, entry);
    }
  }

  return (
    <s-page heading="Speed Optimizer">
      <style>{SPEED_UI_CSS}</style>
      <s-section>
        <s-stack direction="block" gap="base">
          {!embedEnabled && (
            <s-banner tone="warning" heading="Turn on the Speed Optimizer app embed">
              <s-paragraph>
                The LCP image preload and preconnect fixes are added through an app embed, so your
                theme code stays unchanged. Turn it on once in the theme editor, then click Save.
              </s-paragraph>
              <s-button slot="secondary-actions" href={embedUrl} target="_top">
                Enable app embed
              </s-button>
            </s-banner>
          )}

          <div className="so-hero">
            <div className="so-hero-row">
              <div>
                <h2>⚡ One-click speed boost</h2>
                <p>
                  Tests your store on mobile and desktop together, applies safe fixes to the live
                  theme ({liveTheme?.name ?? "—"}), then re-tests both. Every change is backed up and
                  can be rolled back from History.
                </p>
                <div className="so-chips">
                  <span className="so-chip">📱 Mobile</span>
                  <span className="so-chip">🖥️ Desktop</span>
                  <span className="so-chip">🔒 Backup + rollback</span>
                  <span className="so-chip" title={url}>🌐 {url.replace(/^https?:\/\//, "")}</span>
                </div>
              </div>
              <button className="so-cta" onClick={boost} disabled={busy || !liveTheme}>
                {boosting ? "Optimizing…" : "Speed up my store"}
              </button>
            </div>

            {showBoostProgress && (
              <div className="so-progress">
                <ProgressRing percent={boostPercent} />
                <StepList steps={BOOST_STEPS} current={boostStep} failed={!!failed} />
              </div>
            )}
          </div>

          {failed && (
            <s-banner tone="critical" heading="One-click optimization stopped">
              <s-paragraph>{failed}</s-paragraph>
            </s-banner>
          )}
          {boostStep === BOOST_STEPS.length && noChanges && (
            <s-banner tone="info" heading="Live theme is already optimized">
              <s-paragraph>
                All safe fixes are already applied. For more speed, try the medium-risk fix
                (defer JavaScript) on an unpublished theme copy in the "Theme fixes" section below.
              </s-paragraph>
            </s-banner>
          )}
          {boostStep === BOOST_STEPS.length && lastScores && (
            <s-banner tone="success" heading="Your store has been optimized">
              <s-paragraph>{lastScores}</s-paragraph>
            </s-banner>
          )}
          {latest && autoFixes.length > 0 && !lastRun?.after && (
            <s-text color="subdued">
              Fixes the next one-click run will apply: {autoFixes.map((f) => f.title).join(", ")}
            </s-text>
          )}
        </s-stack>
      </s-section>

      {lastRun && (
        <s-section heading="Last optimization">
          <s-stack direction="block" gap="base">
            <s-text color="subdued">
              {lastRun.themeName} · {new Date(lastRun.createdAt).toLocaleString()}
              {!lastRun.after && " · after-test not run yet"}
            </s-text>
            <div className="so-grid">
              {STRATEGIES.map((d) => (
                <CompareCard key={d} device={d} before={lastRun.before} after={lastRun.after} />
              ))}
            </div>
            <s-text color="subdued">Fixes applied: {lastRun.fixes.join(", ") || "—"}</s-text>
            <s-text color="subdued">
              PageSpeed scores vary a little between runs (±5), so compare LCP and FCP too.
            </s-text>
          </s-stack>
        </s-section>
      )}

      <s-section heading="PageSpeed Insights test">
        <s-stack direction="block" gap="base">
          <s-url-field
            label="Page URL"
            value={url}
            onChange={(e) => setUrl(e.currentTarget.value)}
            details="Mobile and desktop are tested together. On a password-protected store, PSI tests the password page."
          />
          <s-stack direction="inline" gap="base">
            <s-button onClick={runTest} disabled={busy} {...(testing ? { loading: true } : {})}>
              Run speed test (mobile + desktop)
            </s-button>
          </s-stack>
          {testing && (
            <div className="so-progress" style={{ border: "1px solid #e3e5ee" }}>
              <ProgressRing percent={testPercent} size={120} />
              <StepList steps={TEST_STEPS} current={testStep} />
            </div>
          )}
        </s-stack>
      </s-section>

      {latest && (
        <s-section heading="Result">
          <s-stack direction="block" gap="base">
            <s-text color="subdued">
              {latest.url} · {new Date(latest.createdAt).toLocaleString()}
            </s-text>
            <div className="so-grid">
              {STRATEGIES.map((d) => (
                <div className="so-card" key={d}>
                  <div className="so-card-head">
                    <span className="so-card-title">{DEVICE[d].icon} {DEVICE[d].label}</span>
                    {previous?.[d] && latest[d] && (
                      <span className="so-muted">
                        Previous {previous[d]!.score} <Delta before={previous[d]!.score} after={latest[d]!.score} />
                      </span>
                    )}
                  </div>
                  <div className="so-compare">
                    <ScoreGauge score={latest[d]?.score} size={110} caption="Performance" />
                  </div>
                  {!latest[d] && <p className="so-muted">Not tested in this run.</p>}
                </div>
              ))}
            </div>

            <div className="so-card">
              <table className="so-metrics">
                <thead>
                  <tr><th>Metric</th><th>📱 Mobile</th><th>🖥️ Desktop</th></tr>
                </thead>
                <tbody>
                  {Object.entries(METRIC_SHORT).map(([id, label]) => (
                    <tr key={id}>
                      <td>{label}</td>
                      <td><MetricValue m={metric(latest.mobile?.metrics, id)} /></td>
                      <td><MetricValue m={metric(latest.desktop?.metrics, id)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <s-heading>Issues (opportunities & diagnostics)</s-heading>
            <ul className="so-issues">
              {[...issues.values()].slice(0, 14).map((issue) => (
                <li className="so-issue" key={issue.title}>
                  <span>
                    {issue.title}
                    {issue.value ? <span className="so-muted"> — {issue.value}</span> : null}
                  </span>
                  <span style={{ display: "flex", gap: 6 }}>
                    {issue.devices.map((d) => (
                      <span className="so-tag" key={d}>{DEVICE[d].label}</span>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </s-stack>
        </s-section>
      )}

      {latest && (
        <s-section heading="Theme fixes (advanced)">
          <s-stack direction="block" gap="base">
            <s-select
              label="Theme"
              value={themeId}
              onChange={(e) => setThemeId(e.currentTarget.value)}
              details="Trying an unpublished copy first is safest. Every change is backed up."
            >
              {store.themes.map((t) => (
                <s-option key={t.id} value={t.id}>
                  {t.role === "MAIN" ? `${t.name} (LIVE)` : t.name}
                </s-option>
              ))}
            </s-select>

            {FIXES.map((fix) => (
              <s-box key={fix.id} padding="base" borderWidth="base" borderRadius="base">
                <s-stack direction="block" gap="small-200">
                  <s-checkbox
                    label={fix.title}
                    checked={selected.includes(fix.id)}
                    onChange={(e) => toggleFix(fix.id, e.currentTarget.checked)}
                  />
                  <s-text color="subdued">{fix.description}</s-text>
                  <s-stack direction="inline" gap="small-200">
                    {fix.metrics.map((m) => (
                      <s-badge key={m}>{m}</s-badge>
                    ))}
                    {recommended.includes(fix.id) && <s-badge tone="info">Recommended</s-badge>}
                    {fix.risk === "medium" && <s-badge tone="warning">Medium risk</s-badge>}
                    {!allowed(fix.id) && <s-badge>Needs Shopify approval · preview only</s-badge>}
                  </s-stack>
                </s-stack>
              </s-box>
            ))}

            <s-stack direction="inline" gap="base">
              <s-button
                onClick={() => runFixes("preview")}
                disabled={!selected.length || fixing || boosting}
                {...(fixing && (fixFetcher.json as any)?.intent === "preview" ? { loading: true } : {})}
              >
                Preview changes
              </s-button>
              <s-button
                variant="primary"
                tone={selectedTheme?.role === "MAIN" ? "critical" : "auto"}
                onClick={() => runFixes("apply")}
                disabled={
                  !selected.length ||
                  !selected.every(allowed) ||
                  fixing ||
                  boosting ||
                  previewData?.intent !== "preview"
                }
                {...(fixing && (fixFetcher.json as any)?.intent === "apply" ? { loading: true } : {})}
              >
                {selectedTheme?.role === "MAIN" ? "Apply to live theme" : "Apply to theme"}
              </s-button>
            </s-stack>
            {!selected.every(allowed) && (
              <s-text color="subdued">
                Fixes marked "Needs Shopify approval" edit theme code. You can preview exactly which
                files they would change; applying them unlocks once Shopify approves theme access.
              </s-text>
            )}

            {previewData?.reports && (
              <s-banner
                tone={previewData.intent === "apply" ? "success" : "info"}
                heading={
                  previewData.intent === "apply"
                    ? `${previewData.changedFiles?.length ?? 0} file(s) updated`
                    : `Preview: ${previewData.changedFiles?.length ?? 0} file(s) will change`
                }
              >
                <s-stack direction="block" gap="small-200">
                  {previewData.reports.map((r) => (
                    <s-paragraph key={r.id}>
                      <s-text type="strong">{r.title}: </s-text>
                      {r.notes.join(" ")}
                      {r.files.length ? ` (${r.files.join(", ")})` : ""}
                    </s-paragraph>
                  ))}
                  {previewData.intent === "apply" && (
                    <s-paragraph>
                      Shopify's cache can take 1–2 minutes to update; then run the speed test again
                      above. If anything looks wrong, roll back from the History page.
                    </s-paragraph>
                  )}
                </s-stack>
              </s-banner>
            )}
          </s-stack>
        </s-section>
      )}

      <s-section slot="aside" heading="Store">
        <s-paragraph>{store.shopName}</s-paragraph>
        <s-paragraph>
          <s-link href={store.storeUrl} target="_blank">{store.storeUrl}</s-link>
        </s-paragraph>
        <s-paragraph>Live theme: {liveTheme?.name ?? "—"}</s-paragraph>
      </s-section>

      <s-section slot="aside" heading="How it works">
        <s-ordered-list>
          <s-list-item>Click "Speed up my store" — the app does the rest.</s-list-item>
          <s-list-item>Mobile and desktop are tested together, before and after.</s-list-item>
          <s-list-item>Only safe fixes are applied to the live theme, with a backup.</s-list-item>
          <s-list-item>Before/after scores for both devices are shown above.</s-list-item>
          <s-list-item>If anything looks wrong, roll back from the History page.</s-list-item>
        </s-ordered-list>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
