import { getConfiguredCloudFallbackProviders, runCloudFallbackChain } from '../server-cloud-fallback.ts';

const REQUIRED_ENV_KEYS = [
  'FIRECRAWL_API_KEY',
  'SCRAPINGANT_API_KEY',
  'ZENROWS_API_KEY',
  'APIFY_TOKEN',
  'CF_ACCOUNT_ID',
  'CF_API_TOKEN',
] as const;

const TARGET_URLS = [
  'https://reddit.com/r/WutheringWaves/s/83mXnVVG29',
  'https://www.reddit.com/r/ClaudeAI/s/gXeas8yMGT',
  'https://www.meesho.com/layasa-new-fashion-sneaker-shoes-sport-shoes-walking-shoes-running-shoes-daily-wear-shoes-comfortable-shoes-for-men/p/82ncd1',
];

interface VerifyRow {
  url: string;
  ok: boolean;
  status: string;
  provider: string;
  title: string;
  wordCount: number;
  hasVideo: boolean;
  imageCount: number;
  elapsedMs: number;
  attemptsSummary: string;
  error?: string | null;
}

function truncate(str: string | null | undefined, max: number): string {
  const clean = String(str || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '-';
  return clean.length > max ? `${clean.slice(0, max - 3)}...` : clean;
}

function formatAttempts(attempts: Array<{ provider: string; ok: boolean; reason?: string }> | undefined): string {
  if (!Array.isArray(attempts) || attempts.length === 0) return '-';
  return attempts
    .map((a) => `${a.provider}:${a.ok ? 'ok' : 'fail'}`)
    .join(', ');
}

async function checkServerStatus(baseUrl: string): Promise<{
  reachable: boolean;
  configuredProviders: string[];
  hasBrightData: boolean;
}> {
  try {
    const res = await fetch(`${baseUrl}/api/cloud-fallback/status`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { reachable: false, configuredProviders: [], hasBrightData: false };
    const data = (await res.json()) as {
      configuredProviders?: string[];
      providers?: { brightdata?: { configured?: boolean } };
    };
    return {
      reachable: true,
      configuredProviders: Array.isArray(data.configuredProviders) ? data.configuredProviders : [],
      hasBrightData: Boolean(data.providers?.brightdata?.configured),
    };
  } catch {
    return { reachable: false, configuredProviders: [], hasBrightData: false };
  }
}

async function main() {
  const inProcessProviders = getConfiguredCloudFallbackProviders(process.env);
  const serverBase = `http://127.0.0.1:${process.env.PORT || 3000}`;

  let useServerProxy = false;
  if (inProcessProviders.length > 0) {
    console.log('=== Environment Key Presence (Direct In-Process) ===');
    for (const k of REQUIRED_ENV_KEYS) {
      const present = Boolean(process.env[k]?.trim());
      console.log(`  ${k}: ${present ? 'PRESENT' : 'MISSING'}`);
    }
    if (process.env.BRIGHTDATA_API_KEY?.trim()) {
      console.log('  WARNING: BRIGHTDATA_API_KEY is set in env (skipped/circuit-broken if returning 401/402).');
    }
  } else {
    const srv = await checkServerStatus(serverBase);
    if (srv.reachable && srv.configuredProviders.length > 0) {
      useServerProxy = true;
      console.log(`=== Environment Key Presence (via Running Dev Server ${serverBase}) ===`);
      console.log(`  Configured Providers: [${srv.configuredProviders.join(', ')}]`);
      if (srv.hasBrightData) {
        console.log('  WARNING: BRIGHTDATA_API_KEY is configured in server runtime (skipped/circuit-broken if returning 401/402).');
      }
    } else {
      console.log('=== Environment Key Presence ===');
      for (const k of REQUIRED_ENV_KEYS) {
        console.log(`  ${k}: MISSING`);
      }
      if (process.env.BRIGHTDATA_API_KEY?.trim()) {
        console.log('  WARNING: BRIGHTDATA_API_KEY is set.');
      }
      console.error('No cloud fallback API keys found in process.env or running local server.');
      process.exit(1);
    }
  }

  console.log('\n=== Running Live Provider Verification ===');
  const rows: VerifyRow[] = [];

  for (const url of TARGET_URLS) {
    console.log(`Checking: ${url}`);
    if (useServerProxy) {
      const res = await fetch(`${serverBase}/api/cloud-fallback/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
        signal: AbortSignal.timeout(135_000),
      });
      const json = (await res.json()) as {
        ok: boolean;
        status?: string;
        provider: string | null;
        title: string | null;
        wordCount: number;
        hasVideo: boolean;
        imageCount: number;
        elapsedMs: number;
        error?: string | null;
        attempts?: Array<{ provider: string; ok: boolean; reason?: string }>;
      };
      rows.push({
        url,
        ok: Boolean(json.ok),
        status: json.status || (json.ok ? 'extracted' : 'failed'),
        provider: json.provider || 'FAILED',
        title: truncate(json.title, 40),
        wordCount: Number(json.wordCount || 0),
        hasVideo: Boolean(json.hasVideo),
        imageCount: Number(json.imageCount || 0),
        elapsedMs: Number(json.elapsedMs || 0),
        attemptsSummary: formatAttempts(json.attempts),
        error: json.error,
      });
    } else {
      const t0 = Date.now();
      const res = await runCloudFallbackChain(url, { skipCache: true });
      const elapsedMs = Date.now() - t0;
      const errReason = !res.ok ? (res.attempts.find((a) => !a.ok && a.reason)?.reason || 'All providers failed') : null;
      rows.push({
        url,
        ok: res.ok,
        status: res.status || (res.ok ? 'extracted' : 'failed'),
        provider: res.provider || 'FAILED',
        title: truncate(res.title, 40),
        wordCount: res.wordCount,
        hasVideo: Boolean(res.videoUrls.length > 0 || res.hlsUrl || res.mediaManifest?.hasVideo),
        imageCount: res.imageUrls.length,
        elapsedMs,
        attemptsSummary: formatAttempts(res.attempts),
        error: errReason,
      });
    }
  }

  console.log('\n=== Verification Summary ===');
  console.table(
    rows.map((r) => ({
      URL: truncate(r.url, 48),
      OK: r.ok ? 'PASS' : 'FAIL',
      Status: r.status,
      'Provider Used': r.provider,
      'Title (40 chars)': r.title,
      'Word Count': r.wordCount,
      'Has Video': r.hasVideo,
      'Image Count': r.imageCount,
      'Time (ms)': r.elapsedMs,
      Attempts: r.attemptsSummary,
    }))
  );

  const failures = rows.filter((r) => !r.ok);
  if (failures.length > 0) {
    console.error('\nFailed URLs:');
    for (const f of failures) {
      console.error(`  - ${f.url}: ${f.error || 'unknown error'} (attempts: ${f.attemptsSummary})`);
    }
    process.exit(1);
  }
  console.log('\nAll target URLs verified successfully.');
}

main().catch((err) => {
  console.error('verify_providers crashed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
