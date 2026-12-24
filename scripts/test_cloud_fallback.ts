import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  clearCloudFallbackCache,
  clearDisabledProviders,
  clearScrapingAntRestrictedDomains,
  deriveRedditAudioUrls,
  detectGeoCountryForUrl,
  extractViaApify,
  extractViaBrightData,
  extractViaCloudflareBrowser,
  extractViaFirecrawl,
  extractViaScrapingAnt,
  extractViaWebIndexFallback,
  extractViaZenRows,
  formatCloudFallbackDiagnostics,
  getCloudFallbackStatus,
  getConfiguredCloudFallbackProviders,
  getDisabledProviders,
  getScrapingAntRestrictedDomains,
  getUtcMonthKey,
  isBlockedOrShellContent,
  isCloudFallbackConfigured,
  isRedditShareUrl,
  loadCloudFallbackUsage,
  parseHtmlToUniversalPayload,
  parseRedditJsonListing,
  raceProviders,
  resolveRedditShareUrl,
  runCloudFallbackChain,
  saveCloudFallbackUsage,
  toRedditJsonUrl,
  type CloudFallbackChainResult,
} from '../server-cloud-fallback.ts';
import {
  listRegisteredAdapters,
  selectAdaptersForTarget,
} from '../server-adapter-registry.ts';
import {
  processAttachmentQueue,
  resolveUniversalBudgets,
  runUniversalMediaExtraction,
  type MediaAttachment,
  type safeDownloadAttachmentAsset,
} from '../server-media-adapters.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeRichArticleHtml(title: string, bodyText: string, imgUrl: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <meta property="og:title" content="${title}" />
  <meta property="og:description" content="${bodyText.slice(0, 140)}" />
  <meta property="og:image" content="${imgUrl}" />
  <meta property="og:site_name" content="Example Blog" />
</head>
<body>
  <article>
    <h1>${title}</h1>
    <p>${bodyText}</p>
    <img src="${imgUrl}" alt="Hero illustration" width="1200" height="800" />
  </article>
</body>
</html>`;
}

function makeEmptyJsShellHtml(): string {
  return `<!doctype html>
<html>
<head><title>Just a moment...</title></head>
<body><div id="__next"></div><script src="/app.js"></script></body>
</html>`;
}

function makeBlinkitProductHtml(): string {
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: 'Zippo Classic Lurid Windproof Lighter',
    brand: { '@type': 'Brand', name: 'Zippo' },
    description: 'Genuine windproof lighter with distinctive click, all-metal construction, and refillable design built for reliable everyday performance.',
    sku: 'ZIP-787877',
    image: [
      'https://cdn.grofers.com/cdn-cgi/image/f=auto/app/images/products/zippo_1.jpg',
      'https://cdn.grofers.com/cdn-cgi/image/f=auto/app/images/products/zippo_2.jpg',
      'https://cdn.grofers.com/cdn-cgi/image/f=auto/app/images/products/zippo_3.jpg',
    ],
    offers: {
      '@type': 'Offer',
      price: 2499,
      priceCurrency: 'INR',
      availability: 'https://schema.org/InStock',
    },
  };
  return `<!doctype html>
<html lang="en">
<head>
  <title>Buy Zippo Classic Lurid Windproof Lighter Online</title>
  <meta property="og:title" content="Zippo Classic Lurid Windproof Lighter" />
  <meta property="og:image" content="https://cdn.grofers.com/cdn-cgi/image/f=auto/app/images/products/zippo_1.jpg" />
  <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
</head>
<body>
  <img src="/static/icon.svg" alt="icon" width="16" height="16" />
  <img src="javascript:alert(1)" alt="bad" />
  <img src="https://cdn.grofers.com/cdn-cgi/image/f=auto/app/images/products/zippo_4.jpg" alt="Zippo packaging" width="800" height="800" />
  <img src="https://cdn.grofers.com/tracking/1x1-pixel.gif" alt="" width="1" height="1" />
</body>
</html>`;
}

test('1. Tier 1 open-site success bypasses Tier 2 completely (0 fallback calls)', async (t) => {
  const dir = makeTempDir('hikidashi-tier1-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const richBody = Array.from({ length: 12 }, () =>
    'This open static article provides rich readable content without any bot wall or login gate so Tier 1 handles it directly.'
  ).join(' ');
  const html = makeRichArticleHtml(
    'Open Portfolio Projects',
    richBody,
    'https://cdn.example.com/images/hero-project.jpg'
  );

  const origFetch = globalThis.fetch;
  let fallbackCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.includes('example.com/projects.html')) {
      return new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    return new Response(Buffer.alloc(256, 7), {
      status: 200,
      headers: { 'content-type': 'image/jpeg', 'content-length': '256' },
    });
  }) as typeof fetch;

  t.after(() => { globalThis.fetch = origFetch; });

  const res = await runUniversalMediaExtraction(
    {
      id: 901,
      capture_id: 901,
      platform: 'web',
      source_type: 'website',
      original_input: 'https://example.com/projects.html',
      normalized_url: 'https://example.com/projects.html',
    },
    {
      callBridge: (async <T = Record<string, unknown>>() => ({
        ok: true,
        code: 0,
        data: { ok: false } as T,
      })),
      mediaLabDir: dir,
      downloadAssets: false,
      allowPlaywrightFallback: false,
      cloudFallbackRunner: async () => {
        fallbackCalls++;
        return {
          ok: true,
          provider: 'scrapingant',
          title: 'Should never be called',
          description: null,
          author: null,
          siteName: null,
          canonicalUrl: null,
          publishedAt: null,
          language: null,
          text: '',
          wordCount: 0,
          imageUrls: [],
          videoUrls: [],
          product: null,
          rawMetadata: {},
          creditsEstimated: 25,
          attempts: [],
        };
      },
    }
  );

  assert.equal(fallbackCalls, 0, 'Tier 2 fallback must NOT be called when Tier 1 succeeds');
  assert.equal(res.cloudFallbackProvider ?? null, null);
  assert.ok(res.text_word_count >= 40, `expected rich Tier 1 text, got ${res.text_word_count} words`);
});

test('2. Indian/Akamai smart cascade tries Firecrawl -> ZenRows(js_render+wait=2500+IN) -> ScrapingAnt(browser=true+IN) and preserves credit ledger', async (t) => {
  clearCloudFallbackCache();
  clearDisabledProviders();
  const dir = makeTempDir('hikidashi-fb-chain-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const usageFilePath = path.join(dir, 'usage.json');

  assert.equal(detectGeoCountryForUrl('https://blinkit.com/prn/zippo/prid/787877'), 'IN');
  assert.equal(detectGeoCountryForUrl('https://www.amazon.in/dp/B0123'), 'IN');
  assert.equal(detectGeoCountryForUrl('https://www.amazon.com/dp/0132350882'), null);

  // Part A: ScrapingAnt escalates browser=false (25 cr) on JS shell -> browser=true (125 cr) = 150 cr total
  const seenUrls: string[] = [];
  const antShellOnlyFetch = (async () =>
    new Response(makeEmptyJsShellHtml(), { status: 200, headers: { 'content-type': 'text/html' } })) as typeof fetch;
  const antBlockedBoth = await extractViaScrapingAnt('https://blinkit.com/prn/zippo/prid/787877', {
    fetchImpl: antShellOnlyFetch,
    usageFilePath: path.join(dir, 'usage_shell_only.json'),
    skipUrlValidation: true,
    scrapingAntBrowser: true,
    env: { SCRAPINGANT_API_KEY: 'test-ant-key-12345' },
  });
  assert.equal(antBlockedBoth.ok, false);

  const antEscalatingFetch = (async (input: RequestInfo | URL) => {
    const u = String(input);
    seenUrls.push(u);
    if (u.includes('browser=false')) {
      return new Response(makeEmptyJsShellHtml(), { status: 200, headers: { 'content-type': 'text/html' } });
    }
    return new Response(makeBlinkitProductHtml(), { status: 200, headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;

  const antRendered = await extractViaScrapingAnt('https://blinkit.com/prn/zippo/prid/787877', {
    fetchImpl: antEscalatingFetch,
    usageFilePath,
    skipUrlValidation: true,
    env: { SCRAPINGANT_API_KEY: 'test-ant-key-12345' },
  });
  assert.equal(antRendered.ok, true);
  assert.equal(antRendered.escalatedBrowser, true);
  assert.equal(antRendered.product?.price, '2499');
  assert.equal(antRendered.imageUrls.length, 4);
  assert.ok(seenUrls[0].includes('proxy_type=residential'));
  assert.ok(seenUrls[0].includes('browser=false'));
  assert.ok(seenUrls[0].includes('proxy_country=IN'));
  assert.ok(seenUrls[1].includes('browser=true'));

  const ledgerAfterAnt = loadCloudFallbackUsage({ usageFilePath });
  assert.equal(ledgerAfterAnt.providers.scrapingant.credits, 150);

  // Part B: On Blinkit (Indian/Akamai), Wave 1 races ZenRows (mode=auto&proxy_country=in) + Firecrawl in parallel
  clearCloudFallbackCache();
  const usageFile2 = path.join(dir, 'usage2.json');
  const failoverCalls: string[] = [];
  const failoverFetch = (async (input: RequestInfo | URL) => {
    const u = String(input);
    failoverCalls.push(u);
    if (u.includes('api.firecrawl.dev/v2/scrape')) {
      return new Response(JSON.stringify({ success: false, error: 'Engine blocked' }), { status: 403 });
    }
    if (u.includes('api.zenrows.com')) {
      return new Response(makeBlinkitProductHtml(), { status: 200, headers: { 'content-type': 'text/html' } });
    }
    throw new Error(`Unexpected URL: ${u}`);
  }) as typeof fetch;

  const chainRes = await runCloudFallbackChain('https://blinkit.com/prn/zippo/prid/787877', {
    fetchImpl: failoverFetch,
    usageFilePath: usageFile2,
    skipUrlValidation: true,
    skipCache: true,
    env: {
      FIRECRAWL_API_KEY: 'test-fc-key-12345',
      SCRAPINGANT_API_KEY: 'test-ant-key-12345',
      ZENROWS_API_KEY: 'test-zen-key-12345',
    },
  });

  assert.equal(chainRes.ok, true);
  assert.equal(chainRes.provider, 'zenrows');
  assert.equal(chainRes.creditsEstimated, 25);
  assert.equal(failoverCalls.length, 2);
  const zenCall = failoverCalls.find((u) => u.includes('api.zenrows.com'))!;
  assert.ok(zenCall);
  assert.ok(zenCall.includes('mode=auto'));
  assert.ok(zenCall.includes('original_status=true'));
  assert.ok(zenCall.includes('proxy_country=in'));
  assert.ok(!zenCall.includes('js_render='));
  assert.ok(!zenCall.includes('premium_proxy='));
  assert.ok(chainRes.attempts.some((a) => a.provider === 'firecrawl' && a.ok === false));
  assert.ok(chainRes.attempts.some((a) => a.provider === 'zenrows' && a.ok === true));

  const ledger2 = loadCloudFallbackUsage({ usageFilePath: usageFile2 });
  assert.equal(ledger2.providers.firecrawl.calls, 1);
  assert.equal(ledger2.providers.zenrows.credits, 25);
});

test('3. Bright Data hard cap blocks requests locally at 4,500 and UTC month rollover resets ledger', async (t) => {
  const dir = makeTempDir('hikidashi-bd-cap-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const usageFilePath = path.join(dir, 'usage.json');

  const currentMonth = getUtcMonthKey();
  saveCloudFallbackUsage(
    {
      month: currentMonth,
      providers: {
        scrapingant: { calls: 0, credits: 0 },
        apify: { calls: 0 },
        zenrows: { calls: 0, credits: 0 },
        brightdata: { calls: 4500 },
        cloudflare: { calls: 0 },
        firecrawl: { calls: 0 },
      },
    },
    { usageFilePath }
  );

  let networkCalled = false;
  const blockedRes = await extractViaBrightData('https://www.amazon.com/dp/0132350882', {
    usageFilePath,
    skipUrlValidation: true,
    env: { BRIGHTDATA_API_KEY: 'test-bd-key-12345', BRIGHTDATA_MONTHLY_CAP: '4500' },
    fetchImpl: (async () => {
      networkCalled = true;
      return new Response('should not reach', { status: 200 });
    }) as typeof fetch,
  });

  assert.equal(networkCalled, false, 'Bright Data must NOT hit network once monthly hard cap is reached');
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.skipped, true);
  assert.match(blockedRes.error || '', /hard cap reached/i);

  // Next UTC month automatically resets ledger
  const nextMonth = new Date();
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1, 1);
  const rolled = loadCloudFallbackUsage({ usageFilePath, now: nextMonth });
  assert.equal(rolled.providers.brightdata.calls, 0);
});

test('4. JSON-LD + OpenGraph product parser extracts Blinkit product details & gallery without UI noise or unsafe schemes', () => {
  const parsed = parseHtmlToUniversalPayload(
    makeBlinkitProductHtml(),
    'https://blinkit.com/prn/zippo-classic-lurid-windproof-lighter/prid/787877'
  );

  assert.equal(parsed.title, 'Zippo Classic Lurid Windproof Lighter');
  assert.equal(parsed.author, 'Zippo');
  assert.equal(parsed.product?.name, 'Zippo Classic Lurid Windproof Lighter');
  assert.equal(parsed.product?.price, '2499');
  assert.equal(parsed.product?.currency, 'INR');
  assert.equal(parsed.product?.availability, 'InStock');
  assert.ok(parsed.text.includes('2499'));
  assert.ok(parsed.text.includes('windproof lighter'));
  assert.equal(parsed.imageUrls.length, 4, `expected 4 unique product images, got ${parsed.imageUrls.length}`);
  assert.ok(parsed.imageUrls.every((u) => /^https?:\/\//i.test(u)), 'all emitted media URLs must be http/https');
  assert.ok(!parsed.imageUrls.some((u) => u.includes('1x1-pixel') || u.includes('.svg')));
});

test('5. Two-step direct CDN download persists images with real SHA-256 without invoking fallback API for binaries', async (t) => {
  const dir = makeTempDir('hikidashi-twostep-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const imageBytes1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const imageBytes2 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 5, 6, 7, 8]);
  const expectedSha1 = crypto.createHash('sha256').update(imageBytes1).digest('hex');
  const expectedSha2 = crypto.createHash('sha256').update(imageBytes2).digest('hex');

  const directCdnCalls: string[] = [];
  const fakeDownloader: typeof safeDownloadAttachmentAsset = async (rawUrl, mediaLabDir, sourceId, orderIndex) => {
    directCdnCalls.push(rawUrl);
    const bytes = orderIndex === 0 ? imageBytes1 : imageBytes2;
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const rel = path.join('attachments', `source_${sourceId}`, `${String(orderIndex + 1).padStart(3, '0')}.bin`);
    const abs = path.join(mediaLabDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, bytes);
    return {
      ok: true,
      reused: false,
      local_rel_path: rel,
      file_size_bytes: bytes.length,
      mime_type: orderIndex === 0 ? 'image/png' : 'image/jpeg',
      width: null,
      height: null,
      duration_seconds: null,
      sha256,
    };
  };

  const fallbackResult: CloudFallbackChainResult = {
    ok: true,
    provider: 'scrapingant',
    title: 'Zippo Lighter',
    description: 'Product description',
    author: 'Zippo',
    siteName: 'blinkit.com',
    canonicalUrl: 'https://blinkit.com/prn/zippo/prid/787877',
    publishedAt: null,
    language: 'en',
    text: 'Zippo Classic Lurid Windproof Lighter INR 2499 InStock',
    wordCount: 8,
    imageUrls: [
      'https://cdn.grofers.com/img/1.png',
      'https://cdn.grofers.com/img/2.jpg',
    ],
    videoUrls: [],
    product: { name: 'Zippo Lighter', price: '2499', currency: 'INR', images: [] },
    rawMetadata: {},
    creditsEstimated: 25,
    attempts: [{ provider: 'scrapingant', ok: true, creditsEstimated: 25 }],
  };

  const attachments: MediaAttachment[] = fallbackResult.imageUrls.map((url, idx) => ({
    order_index: idx,
    media_type: 'image',
    mime_type: idx === 0 ? 'image/png' : 'image/jpeg',
    width: null,
    height: null,
    duration_seconds: null,
    file_size_bytes: null,
    source_url: url,
    local_rel_path: null,
    title_or_alt: fallbackResult.title,
    provenance: `cloud_fallback:${fallbackResult.provider}:image`,
    download_state: 'queued',
    download_error: null,
    skip_reason: null,
    attempt_count: 0,
    last_attempt_at: null,
    sha256: null,
  }));

  const queueRes = await processAttachmentQueue(
    attachments,
    777,
    dir,
    'https://blinkit.com/',
    resolveUniversalBudgets(),
    { downloadAssets: true, downloader: fakeDownloader }
  );

  assert.equal(queueRes.summary.downloaded_count, 2);
  assert.deepEqual(directCdnCalls, fallbackResult.imageUrls);
  assert.equal(queueRes.attachments[0].sha256, expectedSha1);
  assert.equal(queueRes.attachments[1].sha256, expectedSha2);
  assert.ok(fs.existsSync(path.join(dir, queueRes.attachments[0].local_rel_path!)));
  assert.ok(fs.existsSync(path.join(dir, queueRes.attachments[1].local_rel_path!)));

  // Verify adapter registry reports tier_4_cloud_fallback accurately
  const withoutKeys = listRegisteredAdapters({});
  const cfOff = withoutKeys.find((a) => a.id === 'cloud-fallback');
  assert.ok(cfOff);
  assert.equal(cfOff.priorityTier, 'tier_4_cloud_fallback');
  assert.equal(cfOff.available, false);

  const withKeys = selectAdaptersForTarget('web', { SCRAPINGANT_API_KEY: 'configured-key' });
  const cfOn = withKeys.find((a) => a.id === 'cloud-fallback');
  assert.ok(cfOn);
  assert.equal(cfOn.available, true);
});

test('6. Live smoke test (skipped unless cloud fallback API keys are set in environment)', {
  skip: !isCloudFallbackConfigured(),
}, async () => {
  const res = await runCloudFallbackChain(
    'https://blinkit.com/prn/zippo-classic-lurid-windproof-lighter/prid/787877',
    { platform: 'web', tier1Status: 'blocked_external' }
  );
  console.log('Live smoke result:', JSON.stringify({
    ok: res.ok,
    provider: res.provider,
    title: res.title,
    price: res.product?.price,
    imageCount: res.imageUrls.length,
    creditsEstimated: res.creditsEstimated,
    attempts: res.attempts,
  }, null, 2));
  assert.equal(res.ok, true);
});

test('7. India geo-routing covers Meesho and all newly added Indian e-commerce domains', () => {
  const domains = [
    'https://www.meesho.com/cotton-kurta/p/abc123',
    'https://www.ajio.com/p/460123456_black',
    'https://www.jiomart.com/p/groceries/rice/490000123',
    'https://www.bigbasket.com/pd/10000148/onion/',
    'https://www.tatacliq.com/watch/p-mp00000001',
    'https://www.croma.com/laptop/p/300123',
    'https://www.reliancedigital.in/tv/p/493665123',
  ];
  for (const url of domains) {
    assert.equal(detectGeoCountryForUrl(url), 'IN', `Expected IN geo-routing for ${url}`);
  }
});

test('8. Reddit /s/ mobile share link resolves to canonical /comments/ URL and uses ScrapingAnt .json / Arctic Shift / RSS cleanly', async (t) => {
  clearCloudFallbackCache();
  clearDisabledProviders();
  const dir = makeTempDir('hikidashi-reddit-share-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const shareUrl = 'https://www.reddit.com/r/IndiaTech/s/AbC123xYz9';
  const canonicalUrl = 'https://www.reddit.com/r/IndiaTech/comments/1h9xyz/best_budget_phone_2026/';
  assert.equal(isRedditShareUrl(shareUrl), true);
  assert.equal(isRedditShareUrl(canonicalUrl), false);

  const resolvedDirect = await resolveRedditShareUrl(shareUrl, {
    skipUrlValidation: true,
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(init?.redirect, 'manual');
      if (String(input) === shareUrl) {
        return new Response(null, {
          status: 302,
          headers: { location: `${canonicalUrl}?share_id=xyz&utm_medium=android_app` },
        });
      }
      throw new Error(`Unexpected redirect hop: ${String(input)}`);
    }) as typeof fetch,
  });
  assert.equal(resolvedDirect.ok, true);
  assert.equal(resolvedDirect.url, canonicalUrl);
  assert.equal(resolvedDirect.hops, 1);

  // Part A: Arctic Shift + comments tree succeeds at 0 credits when paid ScrapingAnt returns 403
  const seenArctic: string[] = [];
  const arcticRes = await runCloudFallbackChain(shareUrl, {
    skipUrlValidation: true,
    skipCache: true,
    usageFilePath: path.join(dir, 'usage_arctic.json'),
    env: {
      SCRAPINGANT_API_KEY: 'test-ant-key',
      ZENROWS_API_KEY: 'test-zen-key',
    },
    fetchImpl: (async (input: RequestInfo | URL) => {
      const u = String(input);
      seenArctic.push(u);
      if (u === shareUrl) {
        return new Response(null, { status: 302, headers: { location: canonicalUrl } });
      }
      if (u.includes('api.scrapingant.com')) {
        return new Response('Forbidden', { status: 403 });
      }
      if (u.includes('arctic-shift.photon-reddit.com/api/posts/ids?ids=1h9xyz')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: '1h9xyz',
                title: 'Best budget phone in 2026',
                author: 'techfan',
                subreddit: 'IndiaTech',
                selftext: 'Full Arctic Shift archived thread discussing battery, camera, and software updates.',
                created_utc: 1796119200,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('arctic-shift.photon-reddit.com/api/comments/tree?link_id=1h9xyz')) {
        return new Response(
          JSON.stringify({
            data: [{ kind: 't1', data: { author: 'commenter1', body: 'Battery lasts two days easily!' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`ZenRows must not be called when Arctic Shift succeeds: ${u}`);
    }) as typeof fetch,
  });
  assert.equal(arcticRes.ok, true);
  assert.equal(arcticRes.provider, 'reddit_arctic_shift');
  assert.equal(arcticRes.creditsEstimated, 0);
  assert.equal(arcticRes.rawMetadata.resolved_share_url, canonicalUrl);
  assert.match(arcticRes.text, /u\/commenter1: Battery lasts two days easily!/);
  assert.ok(seenArctic.every((u) => !u.includes('zenrows')));

  // Part B: When no paid keys exist & Arctic Shift is down, final RSS fallback succeeds at 0 credits
  const rssAtom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>r/IndiaTech</title>
  <entry>
    <title>Best budget phone in 2026</title>
    <author><name>/u/techfan</name></author>
    <published>2026-12-01T10:00:00Z</published>
    <content type="html">&lt;p&gt;Here is a detailed comparison of reliable budget smartphones with great battery life and display quality.&lt;/p&gt;</content>
  </entry>
</feed>`;
  const rssRes = await runCloudFallbackChain(shareUrl, {
    skipUrlValidation: true,
    skipCache: true,
    usageFilePath: path.join(dir, 'usage_rss.json'),
    env: {},
    fetchImpl: (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u === shareUrl) {
        return new Response(null, { status: 301, headers: { location: canonicalUrl } });
      }
      if (u.includes('arctic-shift.photon-reddit.com')) {
        return new Response('Unavailable', { status: 503 });
      }
      if (u.startsWith('https://old.reddit.com/r/IndiaTech/comments/1h9xyz/best_budget_phone_2026/.rss')) {
        return new Response(rssAtom, { status: 200, headers: { 'content-type': 'application/atom+xml' } });
      }
      throw new Error(`Unexpected URL in RSS fallback: ${u}`);
    }) as typeof fetch,
  });
  assert.equal(rssRes.ok, true);
  assert.equal(rssRes.provider, 'reddit_rss');
  assert.equal(rssRes.creditsEstimated, 0);
  assert.equal(rssRes.rawMetadata.resolved_share_url, canonicalUrl);
});

test('9. Meesho / Akamai 2-wave cascade: Wave 1 [ZenRows(mode=auto, in) || Firecrawl] -> Wave 2 [ScrapingAnt(skip if 422) || Apify(playwright:adaptive)]', async (t) => {
  clearCloudFallbackCache();
  clearDisabledProviders();
  clearScrapingAntRestrictedDomains(false);
  const dir = makeTempDir('hikidashi-meesho-cascade-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const akamaiShell = `<!doctype html><html><head><title>Access Denied</title></head><body><h1>Access Denied</h1><p>You don't have permission to access this page on edgesuite.net. Reference #18.abc123</p></body></html>`;
  const seenProviders: string[] = [];

  const res = await runCloudFallbackChain('https://www.meesho.com/cotton-kurta/p/abc123', {
    skipUrlValidation: true,
    skipCache: true,
    usageFilePath: path.join(dir, 'usage_meesho.json'),
    env: {
      FIRECRAWL_API_KEY: 'test-fc-key',
      ZENROWS_API_KEY: 'test-zen-key',
      SCRAPINGANT_API_KEY: 'test-ant-key',
      APIFY_TOKEN: 'test-apify-key',
      CF_ACCOUNT_ID: 'cf_acc_123',
      CF_API_TOKEN: 'cf_tok_123',
    },
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      if (u.includes('api.cloudflare.com')) {
        throw new Error('Cloudflare Browser Rendering must be skipped on Meesho / Akamai Indian sites');
      }
      if (u.includes('api.scrapingant.com')) {
        throw new Error('ScrapingAnt must skip meesho.com in 0ms (pre-seeded 422 restricted domain)');
      }
      if (u.includes('api.firecrawl.dev/v2/scrape')) {
        seenProviders.push('firecrawl');
        const body = JSON.parse(String(init?.body || '{}')) as { location?: { country?: string }; proxy?: string };
        assert.equal(body.proxy, 'auto');
        assert.equal(body.location?.country, 'IN');
        return new Response(
          JSON.stringify({ success: true, data: { html: akamaiShell, markdown: 'Access Denied Reference #18.' } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('api.zenrows.com')) {
        seenProviders.push('zenrows');
        assert.ok(u.includes('mode=auto'));
        assert.ok(u.includes('original_status=true'));
        assert.ok(u.includes('proxy_country=in'));
        assert.ok(!u.includes('js_render='));
        assert.ok(!u.includes('premium_proxy='));
        return new Response(akamaiShell, { status: 200, headers: { 'content-type': 'text/html' } });
      }
      if (u.includes('api.apify.com')) {
        seenProviders.push('apify');
        const body = JSON.parse(String(init?.body || '{}')) as { crawlerType?: string };
        assert.equal(body.crawlerType, 'playwright:adaptive');
        return new Response(
          JSON.stringify([{ title: 'Meesho Cotton Kurta', text: 'Comfortable printed cotton kurta available in multiple sizes and fast delivery.' }]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${u}`);
    }) as typeof fetch,
  });

  assert.equal(res.ok, true);
  assert.equal(res.provider, 'apify');
  assert.ok(seenProviders.includes('firecrawl'));
  assert.ok(seenProviders.includes('zenrows'));
  assert.ok(seenProviders.includes('apify'));
});

test('10. Self-diagnosing fallback formatter and status payload expose names/statuses only and redact secrets', (t) => {
  const dir = makeTempDir('hikidashi-fb-diag-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const usageFilePath = path.join(dir, 'usage.json');

  // Zero keys loaded
  assert.deepEqual(getConfiguredCloudFallbackProviders({}), []);
  assert.equal(formatCloudFallbackDiagnostics([], {}), 'fallback keys loaded: none');
  const emptyStatus = getCloudFallbackStatus({ env: {}, usageFilePath });
  assert.deepEqual(emptyStatus.configuredProviders, []);
  assert.equal(emptyStatus.configured, false);
  assert.ok(emptyStatus.usage && emptyStatus.usage.providers);

  // Keys loaded — verify names/statuses only and redaction of accidental secret echoes
  const secretAnt = 'ant_super_secret_value_999';
  const secretZen = 'zen_super_secret_value_888';
  const env = {
    SCRAPINGANT_API_KEY: secretAnt,
    ZENROWS_API_KEY: secretZen,
    APIFY_TOKEN: 'apify_super_secret_value_777',
  };
  assert.deepEqual(getConfiguredCloudFallbackProviders(env), ['scrapingant', 'zenrows', 'apify']);

  const summary = formatCloudFallbackDiagnostics(
    [
      { provider: 'scrapingant', ok: false, reason: `HTTP 403: Bad key ${secretAnt}` },
      { provider: 'zenrows', ok: false, reason: `HTTP 422: Target blocked (?apikey=${secretZen})` },
    ],
    env
  );
  assert.ok(summary.includes('fallback keys loaded: [scrapingant, zenrows, apify]'));
  assert.ok(summary.includes('scrapingant: 403 (Bad key [REDACTED])'));
  assert.ok(summary.includes('zenrows: 422 (Target blocked (?apikey=[REDACTED]))'));
  assert.ok(!summary.includes(secretAnt));
  assert.ok(!summary.includes(secretZen));

  const statusJson = JSON.stringify(getCloudFallbackStatus({ env, usageFilePath }));
  assert.ok(!statusJson.includes(secretAnt));
  assert.ok(!statusJson.includes(secretZen));
  assert.ok(!statusJson.includes('apify_super_secret_value_777'));
  const parsedStatus = JSON.parse(statusJson) as { configuredProviders: string[]; usage: { month: string; providers: Record<string, unknown> } };
  assert.deepEqual(parsedStatus.configuredProviders, ['scrapingant', 'zenrows', 'apify']);
  assert.ok(parsedStatus.usage.month && parsedStatus.usage.providers.scrapingant);
});

test('11. ZenRows always sends js_render+premium_proxy+wait=2500+IN, Apify sends exact 2026 per-Actor schemas + Reddit fallback, and social cascade orders Apify -> Firecrawl v2 -> ZenRows -> ScrapingAnt', async (t) => {
  clearCloudFallbackCache();
  clearDisabledProviders();
  const dir = makeTempDir('hikidashi-provider-fixes-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const usageFilePath = path.join(dir, 'usage.json');

  // 1) ZenRows always uses mode=auto&original_status=true&proxy_country=in (no js_render / premium_proxy)
  const zenUrls: string[] = [];
  const zenRes = await extractViaZenRows('https://www.meesho.com/cotton-kurta/p/abc123', {
    skipUrlValidation: true,
    usageFilePath,
    env: { ZENROWS_API_KEY: 'test-zen-key' },
    fetchImpl: (async (input: RequestInfo | URL) => {
      const u = String(input);
      zenUrls.push(u);
      return new Response(makeBlinkitProductHtml(), { status: 200, headers: { 'content-type': 'text/html' } });
    }) as typeof fetch,
  });
  assert.equal(zenRes.ok, true);
  assert.equal(zenUrls.length, 1);
  assert.ok(zenUrls[0].includes('mode=auto'));
  assert.ok(zenUrls[0].includes('original_status=true'));
  assert.ok(zenUrls[0].includes('proxy_country=in'));
  assert.ok(!zenUrls[0].includes('js_render='));
  assert.ok(!zenUrls[0].includes('premium_proxy='));

  // 2) Apify exact 2026 schemas per Actor
  const cases: Array<{ platform: string; actorEnv?: Record<string, string>; url: string; expectedActor: string; expectedBody: Record<string, unknown> }> = [
    {
      platform: 'general',
      url: 'https://example.com/page',
      expectedActor: 'apify~website-content-crawler',
      expectedBody: { startUrls: [{ url: 'https://example.com/page' }], maxCrawlPages: 1, crawlerType: 'cheerio' },
    },
    {
      platform: 'general',
      actorEnv: { APIFY_GENERAL_ACTOR: 'apify~web-scraper' },
      url: 'https://example.com/article',
      expectedActor: 'apify~web-scraper',
      expectedBody: { startUrls: [{ url: 'https://example.com/article' }], maxCrawlPages: 1 },
    },
    {
      platform: 'reddit',
      url: 'https://www.reddit.com/r/ClaudeAI/comments/abc123/test/',
      expectedActor: 'scrape-lads~reddit-scraper',
      expectedBody: { urls: ['https://www.reddit.com/r/ClaudeAI/comments/abc123/test/'], maxPosts: 1, maxComments: 15, scrapeComments: true },
    },
    {
      platform: 'instagram',
      url: 'https://www.instagram.com/p/ABC123/',
      expectedActor: 'apify~instagram-scraper',
      expectedBody: { directUrls: ['https://www.instagram.com/p/ABC123/'], resultsLimit: 1 },
    },
    {
      platform: 'tiktok',
      url: 'https://www.tiktok.com/@user/video/123456',
      expectedActor: 'clockworks~tiktok-scraper',
      expectedBody: { postURLs: ['https://www.tiktok.com/@user/video/123456'], resultsPerPage: 1 },
    },
    {
      platform: 'facebook',
      url: 'https://www.facebook.com/page/posts/999',
      expectedActor: 'apify~facebook-posts-scraper',
      expectedBody: { startUrls: [{ url: 'https://www.facebook.com/page/posts/999' }], resultsLimit: 1 },
    },
    {
      platform: 'linkedin',
      url: 'https://www.linkedin.com/in/example/',
      expectedActor: 'harvestapi~linkedin-profile-posts',
      expectedBody: { targetUrls: ['https://www.linkedin.com/in/example/'], maxPosts: 5 },
    },
  ];
  for (const c of cases) {
    let seenUrl = '';
    let seenBody: unknown = null;
    await extractViaApify(c.url, c.platform, {
      skipUrlValidation: true,
      usageFilePath,
      env: { APIFY_TOKEN: 'test-apify-token', ...(c.actorEnv || {}) },
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        seenUrl = String(input);
        seenBody = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify([{ title: 'OK', text: 'Content extracted cleanly with full non-shell text for validation.' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    assert.ok(seenUrl.includes(encodeURIComponent(c.expectedActor)), `Expected actor ${c.expectedActor} in ${seenUrl}`);
    assert.ok(seenUrl.includes('timeout=45&memory=1024'), `Expected timeout=45&memory=1024 in ${seenUrl}`);
    assert.deepEqual(seenBody, c.expectedBody, `Unexpected Apify body for ${c.platform}/${c.expectedActor}`);
  }

  // 2b) Reddit Apify actor automatically falls back from scrape-lads~reddit-scraper to tri_angle~reddit-scraper on 404
  const seenRedditActors: string[] = [];
  const redditFallbackRes = await extractViaApify('https://www.reddit.com/r/ClaudeAI/comments/abc123/test/', 'reddit', {
    skipUrlValidation: true,
    usageFilePath,
    env: { APIFY_TOKEN: 'test-apify-token' },
    fetchImpl: (async (input: RequestInfo | URL) => {
      const u = String(input);
      seenRedditActors.push(u);
      if (u.includes('scrape-lads~reddit-scraper')) {
        return new Response(JSON.stringify({ error: { message: 'Actor was not found' } }), { status: 404 });
      }
      return new Response(
        JSON.stringify([{ title: 'Fallback Reddit Title', selftext: 'Fallback Reddit post body extracted cleanly via tri_angle.' }]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch,
  });
  assert.equal(redditFallbackRes.ok, true);
  assert.equal(seenRedditActors.length, 2);
  assert.ok(seenRedditActors[0].includes('scrape-lads~reddit-scraper'));
  assert.ok(seenRedditActors[1].includes('tri_angle~reddit-scraper'));

  // 3) Social 2-wave race: Wave 1 [Apify || Firecrawl v2] -> Wave 2 [ZenRows (mode=auto)]
  const calledProviders: string[] = [];
  const socialRes = await runCloudFallbackChain('https://www.instagram.com/p/XYZ789/', {
    platform: 'instagram',
    skipUrlValidation: true,
    skipCache: true,
    usageFilePath: path.join(dir, 'usage_social.json'),
    tier1Status: 'http_403',
    env: {
      APIFY_TOKEN: 'test-apify-token',
      FIRECRAWL_API_KEY: 'test-fc-key',
      ZENROWS_API_KEY: 'test-zen-key',
    },
    fetchImpl: (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes('api.apify.com')) {
        calledProviders.push('apify');
        return new Response(JSON.stringify({ error: { message: 'bad input' } }), { status: 400 });
      }
      if (u.includes('api.firecrawl.dev/v2/scrape')) {
        calledProviders.push('firecrawl');
        return new Response(JSON.stringify({ success: false, error: 'blocked' }), { status: 403 });
      }
      if (u.includes('api.zenrows.com')) {
        calledProviders.push('zenrows');
        assert.ok(u.includes('mode=auto'));
        assert.ok(!u.includes('js_render='));
        return new Response(makeRichArticleHtml('IG Post via ZenRows', 'Captured post caption and media metadata cleanly after Wave 1 failures.', 'https://cdn.example.com/ig.jpg'), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      throw new Error(`Unexpected URL: ${u}`);
    }) as typeof fetch,
  });
  assert.equal(socialRes.ok, true);
  assert.equal(socialRes.provider, 'zenrows');
  assert.ok(calledProviders.includes('apify'));
  assert.ok(calledProviders.includes('firecrawl'));
  assert.equal(calledProviders[calledProviders.length - 1], 'zenrows');
});

test('12. Reddit login shell rejection + .json?raw_json=1 v.redd.it video/audio/gallery/comments extraction', async (t) => {
  clearCloudFallbackCache();
  clearDisabledProviders();
  const dir = makeTempDir('hikidashi-cf-reddit-json-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const usageFilePath = path.join(dir, 'usage.json');
  const env = {
    SCRAPINGANT_API_KEY: 'ant_test_key',
    ZENROWS_API_KEY: 'zen_test_key',
    FIRECRAWL_API_KEY: 'fc_test_key',
  } as unknown as NodeJS.ProcessEnv;

  // A. toRedditJsonUrl strips query/hash and appends .json?raw_json=1
  assert.equal(
    toRedditJsonUrl('https://www.reddit.com/r/ClaudeAI/s/gXeas8yMGT?utm_source=share#fragment'),
    'https://www.reddit.com/r/ClaudeAI/s/gXeas8yMGT.json?raw_json=1'
  );
  assert.equal(
    toRedditJsonUrl('https://old.reddit.com/r/LocalLLaMA/comments/abc123/demo_post/'),
    'https://www.reddit.com/r/LocalLLaMA/comments/abc123/demo_post.json?raw_json=1'
  );

  // B. Reject "Welcome to Reddit" / "Log in or sign up to personalize your feed" across ScrapingAnt, ZenRows, Firecrawl
  const redditWallHtml = `<!doctype html><html><head><title>Welcome to Reddit</title></head><body>
    <h1>Welcome to Reddit</h1>
    <p>Log in or sign up to personalize your feed</p>
  </body></html>`;
  const wallFetch: typeof fetch = (async () =>
    new Response(redditWallHtml, { status: 200, headers: { 'content-type': 'text/html' } })) as typeof fetch;

  const antWall = await extractViaScrapingAnt('https://www.reddit.com/r/ClaudeAI/comments/xyz/post/', {
    env,
    usageFilePath,
    skipUrlValidation: true,
    fetchImpl: wallFetch,
  });
  assert.equal(antWall.ok, false);
  assert.match(antWall.error || '', /Reddit soft login wall/i);

  const zenWall = await extractViaZenRows('https://www.reddit.com/r/ClaudeAI/comments/xyz/post/', {
    env,
    usageFilePath,
    skipUrlValidation: true,
    fetchImpl: wallFetch,
  });
  assert.equal(zenWall.ok, false);
  assert.match(zenWall.error || '', /Reddit soft login wall/i);

  const fcWall = await extractViaFirecrawl('https://www.reddit.com/r/ClaudeAI/comments/xyz/post/', {
    env,
    usageFilePath,
    skipUrlValidation: true,
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: { html: redditWallHtml, markdown: 'Log in or sign up to personalize your feed', metadata: { title: 'Welcome to Reddit' } },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch,
  });
  assert.equal(fcWall.ok, false);
  assert.match(fcWall.error || '', /Reddit soft login wall/i);

  // C. parseRedditJsonListing + deriveRedditAudioUrls extract title, author, selftext + top comments, v.redd.it video, DASH_AUDIO_128, HLS, gallery & preview images
  assert.deepEqual(deriveRedditAudioUrls('https://v.redd.it/vid123/DASH_720.mp4?source=fallback', true), [
    'https://v.redd.it/vid123/DASH_AUDIO_128.mp4',
    'https://v.redd.it/vid123/DASH_audio.mp4',
  ]);
  assert.deepEqual(deriveRedditAudioUrls('https://v.redd.it/vid123/DASH_720.mp4?source=fallback', false), []);

  const sampleListing = [
    {
      kind: 'Listing',
      data: {
        children: [
          {
            kind: 't3',
            data: {
              id: 'xyz999',
              title: 'Claude workflow demo & benchmarks',
              author: 'alice_dev',
              subreddit_name_prefixed: 'r/ClaudeAI',
              permalink: '/r/ClaudeAI/comments/xyz999/claude_workflow_demo/',
              created_utc: 1735000000,
              selftext: 'Here is a walkthrough of our agentic coding loop with benchmarks.',
              url_overridden_by_dest: 'https://i.redd.it/mainhero999.png',
              secure_media: {
                reddit_video: {
                  fallback_url: 'https://v.redd.it/vid123/DASH_720.mp4?source=fallback',
                  hls_url: 'https://v.redd.it/vid123/HLSPlaylist.m3u8',
                  dash_url: 'https://v.redd.it/vid123/DASHPlaylist.mpd',
                  has_audio: true,
                  duration: 42,
                },
              },
              crosspost_parent_list: [
                {
                  secure_media: {
                    reddit_video: {
                      fallback_url: 'https://v.redd.it/cross456/DASH_480.mp4?source=fallback',
                    },
                  },
                },
              ],
              gallery_data: { items: [{ media_id: 'g2' }, { media_id: 'g1' }] },
              media_metadata: {
                g1: { status: 'valid', s: { u: 'https://preview.redd.it/gallery1.jpg?width=1080&amp;format=pjpg' } },
                g2: { status: 'valid', s: { u: 'https://preview.redd.it/gallery2.png?width=1080&amp;format=png' } },
              },
              preview: {
                images: [
                  {
                    source: { url: 'https://preview.redd.it/thumb999.jpg?width=960&amp;auto=webp' },
                  },
                ],
              },
            },
          },
        ],
      },
    },
    {
      kind: 'Listing',
      data: {
        children: [
          {
            kind: 't1',
            data: { author: 'bob_reviewer', body: 'Latency dropped by 40% in our tests!' },
          },
          {
            kind: 't1',
            data: { author: 'carol', body: '[deleted]' },
          },
        ],
      },
    },
  ];

  const parsedJson = parseRedditJsonListing(JSON.stringify(sampleListing), 'https://www.reddit.com/r/ClaudeAI/s/gXeas8yMGT');
  assert.ok(parsedJson);
  assert.equal(parsedJson!.title, 'Claude workflow demo & benchmarks');
  assert.equal(parsedJson!.author, 'u/alice_dev');
  assert.equal(parsedJson!.durationSeconds, 42);
  assert.match(parsedJson!.text, /walkthrough of our agentic coding loop/);
  assert.match(parsedJson!.text, /u\/bob_reviewer: Latency dropped by 40%/);
  assert.ok(parsedJson!.videoUrls.includes('https://v.redd.it/vid123/DASH_720.mp4?source=fallback'));
  assert.ok(parsedJson!.videoUrls.includes('https://v.redd.it/vid123/HLSPlaylist.m3u8'));
  assert.ok(parsedJson!.videoUrls.includes('https://v.redd.it/cross456/DASH_480.mp4?source=fallback'));
  assert.ok(parsedJson!.audioUrls?.includes('https://v.redd.it/vid123/DASH_AUDIO_128.mp4'));
  assert.ok(parsedJson!.imageUrls.includes('https://i.redd.it/mainhero999.png'));
  assert.ok(parsedJson!.imageUrls.some((u) => u.includes('preview.redd.it/gallery2.png')));
  assert.ok(parsedJson!.imageUrls.some((u) => u.includes('preview.redd.it/gallery1.jpg')));
  assert.ok(parsedJson!.imageUrls.some((u) => u.includes('preview.redd.it/thumb999.jpg')));

  // D. End-to-end chain on /s/ share URL: Share resolve -> ScrapingAnt hits wall -> Firecrawl/ArcticShift unavailable -> ZenRows (.json with js_render+premium_proxy) succeeds with mediaManifest flags
  clearCloudFallbackCache();
  let zenUrlSeen = '';
  const chainRes = await runCloudFallbackChain('https://www.reddit.com/r/ClaudeAI/s/gXeas8yMGT', {
    env,
    usageFilePath,
    skipUrlValidation: true,
    skipCache: true,
    fetchImpl: (async (input: string | URL) => {
      const u = typeof input === 'string' ? input : input.toString();
      if (u.startsWith('https://www.reddit.com/r/ClaudeAI/s/')) {
        return new Response('Forbidden', { status: 403 });
      }
      if (u.includes('.rss') || u.includes('arctic-shift')) {
        return new Response('Forbidden', { status: 403 });
      }
      if (u.includes('api.firecrawl.dev')) {
        return new Response(JSON.stringify({ success: false, error: 'blocked' }), { status: 403 });
      }
      if (u.includes('api.scrapingant.com')) {
        const qp = new URL(u).searchParams;
        assert.equal(qp.get('proxy_type'), 'residential');
        assert.equal(qp.get('browser'), 'false');
        return new Response(redditWallHtml, { status: 200, headers: { 'content-type': 'text/html' } });
      }
      if (u.includes('api.zenrows.com')) {
        const qp = new URL(u).searchParams;
        zenUrlSeen = qp.get('url') || '';
        assert.equal(qp.get('mode'), 'auto');
        assert.equal(qp.get('original_status'), 'true');
        assert.equal(qp.get('js_render'), null);
        assert.equal(qp.get('premium_proxy'), null);
        return new Response(JSON.stringify(sampleListing), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`Unexpected URL: ${u}`);
    }) as typeof fetch,
  });

  assert.equal(chainRes.ok, true);
  assert.equal(chainRes.provider, 'zenrows');
  assert.equal(zenUrlSeen, 'https://www.reddit.com/r/ClaudeAI/s/gXeas8yMGT.json?raw_json=1');
  assert.equal(chainRes.title, 'Claude workflow demo & benchmarks');
  assert.equal(chainRes.author, 'u/alice_dev');
  assert.match(chainRes.text, /u\/bob_reviewer: Latency dropped by 40%/);
  assert.ok(chainRes.mediaManifest);
  assert.equal(chainRes.mediaManifest!.hasVideo, true);
  assert.equal(chainRes.mediaManifest!.hasAudio, true);
  assert.equal(chainRes.mediaManifest!.hasImages, true);
  assert.ok(chainRes.mediaManifest!.videoUrls.includes('https://v.redd.it/vid123/DASH_720.mp4?source=fallback'));
  assert.ok(chainRes.mediaManifest!.audioUrls.includes('https://v.redd.it/vid123/DASH_AUDIO_128.mp4'));
  assert.ok(chainRes.mediaManifest!.imageUrls.includes('https://i.redd.it/mainhero999.png'));
});

test('13. isBlockedOrShellContent rejects Reddit shells, Akamai/Cloudflare challenges, and empty SPAs; allows real content', () => {
  assert.equal(isBlockedOrShellContent('<html><head><title>Reddit - The heart of the internet</title></head><body>Skip to main content</body></html>').blocked, true);
  assert.equal(isBlockedOrShellContent('<p>Log in or sign up to personalize your feed</p>', 'Some Title').blocked, true);
  assert.equal(isBlockedOrShellContent('Attention Required! | Cloudflare please complete check').blocked, true);
  assert.equal(isBlockedOrShellContent('<html><body><div id="root"></div><script src="/main.js"></script></body></html>').blocked, true);
  assert.equal(
    isBlockedOrShellContent(
      makeRichArticleHtml('Real Technical Deep Dive', 'Engineering notes comparing SQLite WAL mode with FTS5 indexing across production capture workloads and benchmarks.', 'https://cdn.example.com/chart.png'),
      'Real Technical Deep Dive',
      'https://example.com/deep-dive'
    ).blocked,
    false
  );
});

test('14. Cloudflare Browser Run uses /browser-run/content & skips Reddit/Akamai, plus Bright Data 402 circuit-breaker trips immediately', async (t) => {
  clearDisabledProviders();
  const dir = makeTempDir('hikidashi-cf-bd-');
  t.after(() => {
    clearDisabledProviders();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const usageFilePath = path.join(dir, 'usage.json');
  const env = {
    CF_ACCOUNT_ID: 'acc_test_123',
    CF_API_TOKEN: 'tok_test_456',
    BRIGHTDATA_API_KEY: 'bd_test_789',
  };

  // Cloudflare skips Reddit and Akamai/Indian domains cleanly without network call
  let netCalled = false;
  const skipReddit = await extractViaCloudflareBrowser('https://www.reddit.com/r/ClaudeAI/comments/abc/test/', {
    skipUrlValidation: true,
    usageFilePath,
    env,
    fetchImpl: (async () => {
      netCalled = true;
      return new Response('nope', { status: 500 });
    }) as typeof fetch,
  });
  assert.equal(skipReddit.skipped, true);
  assert.equal(netCalled, false);

  const skipMeesho = await extractViaCloudflareBrowser('https://www.meesho.com/shoes/p/82ncd1', {
    skipUrlValidation: true,
    usageFilePath,
    env,
    fetchImpl: (async () => {
      netCalled = true;
      return new Response('nope', { status: 500 });
    }) as typeof fetch,
  });
  assert.equal(skipMeesho.skipped, true);
  assert.equal(netCalled, false);

  // Cloudflare hits /browser-run/content on a general SPA and parses JSON { success: true, result }
  let seenCfUrl = '';
  let seenCfBody: Record<string, unknown> = {};
  const cfOk = await extractViaCloudflareBrowser('https://example.org/spa-article', {
    skipUrlValidation: true,
    usageFilePath,
    env,
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenCfUrl = String(input);
      seenCfBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          success: true,
          result: makeRichArticleHtml(
            'Rendered SPA Article',
            'Cloudflare Browser Rendering rendered the full JavaScript DOM tree cleanly with real paragraphs.',
            'https://cdn.example.org/hero.jpg'
          ),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch,
  });
  assert.equal(cfOk.ok, true);
  assert.ok(seenCfUrl.endsWith('/client/v4/accounts/acc_test_123/browser-run/content'));
  assert.deepEqual(seenCfBody, {
    url: 'https://example.org/spa-article',
    gotoOptions: { waitUntil: 'networkidle2', timeout: 25000 },
  });

  // Bright Data 402 trips circuit breaker so second call skips without hitting network
  let bdCalls = 0;
  const bdFail = await extractViaBrightData('https://example.org/page', {
    skipUrlValidation: true,
    usageFilePath,
    env,
    fetchImpl: (async () => {
      bdCalls++;
      return new Response('Payment Required', { status: 402 });
    }) as typeof fetch,
  });
  assert.equal(bdFail.ok, false);
  assert.equal(bdCalls, 1);
  assert.equal(getDisabledProviders().brightdata, 'disabled after 402');

  const bdSkipped = await extractViaBrightData('https://example.org/page2', {
    skipUrlValidation: true,
    usageFilePath,
    env,
    fetchImpl: (async () => {
      bdCalls++;
      return new Response('Should not be called', { status: 200 });
    }) as typeof fetch,
  });
  assert.equal(bdSkipped.skipped, true);
  assert.equal(bdCalls, 1);
});

test('15. raceProviders cancels losing in-flight requests cleanly and ScrapingAnt caches HTTP 422 domains in 0ms', async (t) => {
  clearScrapingAntRestrictedDomains(false);
  const dir = makeTempDir('hikidashi-race-422-');
  t.after(() => {
    clearScrapingAntRestrictedDomains(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const usageFilePath = path.join(dir, 'usage.json');

  // A. raceProviders aborts slow sibling immediately when fast sibling wins
  let slowAborted = false;
  const raceResult = await raceProviders(
    [
      {
        provider: 'fast_winner',
        run: async () => ({
          ok: true,
          provider: 'firecrawl',
          payload: parseHtmlToUniversalPayload(
            makeRichArticleHtml(
              'Fast Winner Article',
              'This article arrived immediately with real non-shell readable body paragraphs for testing.',
              'https://cdn.example.org/win.jpg'
            ),
            'https://example.org/win'
          ),
        }),
      },
      {
        provider: 'slow_loser',
        run: (signal) =>
          new Promise((resolve) => {
            const onAbort = () => {
              slowAborted = true;
              resolve({ ok: false, provider: 'zenrows', error: 'aborted' });
            };
            if (signal.aborted) return onAbort();
            signal.addEventListener('abort', onAbort, { once: true });
          }),
      },
    ],
    5000,
    { targetUrl: 'https://example.org/win' }
  );
  assert.ok(raceResult.winner);
  assert.equal(raceResult.winner!.provider, 'firecrawl');
  assert.equal(slowAborted, true, 'Loser in raceProviders must receive AbortSignal immediately');

  // B. ScrapingAnt caches HTTP 422 restricted domain dynamically
  let antCalls = 0;
  const antFetch = (async () => {
    antCalls++;
    return new Response(JSON.stringify({ detail: 'This domain is not allowed for Free subscription plan' }), {
      status: 422,
    });
  }) as typeof fetch;

  const first422 = await extractViaScrapingAnt('https://www.ajio.com/p/123456', {
    skipUrlValidation: true,
    usageFilePath,
    env: { SCRAPINGANT_API_KEY: 'test-ant-key' },
    fetchImpl: antFetch,
  });
  assert.equal(first422.ok, false);
  assert.equal(antCalls, 1);
  assert.ok(getScrapingAntRestrictedDomains().includes('ajio.com'));

  const secondSkipped = await extractViaScrapingAnt('https://www.ajio.com/p/999999', {
    skipUrlValidation: true,
    usageFilePath,
    env: { SCRAPINGANT_API_KEY: 'test-ant-key' },
    fetchImpl: antFetch,
  });
  assert.equal(secondSkipped.ok, false);
  assert.equal(secondSkipped.skipped, true);
  assert.equal(antCalls, 1, 'Cached 422 domain must skip ScrapingAnt in 0ms without hitting network');
});

test('16. Zero-key last-resort Wayback + DuckDuckGo HTML fallback returns status=partial with canonicalUrl preserved', async (t) => {
  clearCloudFallbackCache();
  const dir = makeTempDir('hikidashi-zero-key-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const usageFilePath = path.join(dir, 'usage.json');
  const meeshoUrl =
    'https://www.meesho.com/layasa-new-fashion-sneaker-shoes-sport-shoes-walking-shoes-for-men/p/82ncd1';

  // A. DuckDuckGo HTML fallback with keyword query fallback returns partial + preserves canonicalUrl
  const seenQueries: string[] = [];
  const ddgHtml = `<!doctype html><html><body>
    <div class="result">
      <a class="result__a" href="https://www.meesho.com/layasa-new-fashion-sneaker-shoes/p/82ncd1">Layasa New Fashion Sneaker Shoes for Men | Meesho</a>
      <span class="result__url">meesho.com/layasa-new-fashion-sneaker-shoes/p/82ncd1</span>
      <a class="result__snippet">Buy Layasa New Fashion Sneaker Shoes Sport Shoes Running Shoes for Men at ₹399 on Meesho. Rated 4.1 stars with free delivery and easy returns.</a>
    </div>
  </body></html>`;

  const chainRes = await runCloudFallbackChain(meeshoUrl, {
    skipUrlValidation: true,
    skipCache: true,
    usageFilePath,
    env: {},
    fetchImpl: (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes('archive.org/wayback/available')) {
        return new Response(JSON.stringify({ archived_snapshots: {} }), { status: 200 });
      }
      if (u.includes('html.duckduckgo.com/html/')) {
        const q = new URL(u).searchParams.get('q') || '';
        seenQueries.push(q);
        if (q.startsWith('http')) {
          // Simulate exact URL returning empty so slug keyword query runs
          return new Response('<html><body>No results.</body></html>', { status: 200 });
        }
        return new Response(ddgHtml, { status: 200, headers: { 'content-type': 'text/html' } });
      }
      throw new Error(`Unexpected URL: ${u}`);
    }) as typeof fetch,
  });

  assert.equal(chainRes.ok, true);
  assert.equal(chainRes.status, 'partial');
  assert.equal(chainRes.provider, 'web_index_fallback');
  assert.equal(chainRes.canonicalUrl, meeshoUrl);
  assert.match(chainRes.title || '', /Layasa New Fashion Sneaker Shoes/i);
  assert.ok(chainRes.wordCount >= 15);
  assert.equal(chainRes.product?.price, '399');
  assert.equal(seenQueries.length, 2);
  assert.ok(seenQueries[1].startsWith('site:meesho.com'));
  assert.ok(seenQueries[1].includes('82ncd1'));

  // B. Wayback Machine snapshot returns partial when available
  const wbRes = await extractViaWebIndexFallback(meeshoUrl, {
    skipUrlValidation: true,
    fetchImpl: (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes('archive.org/wayback/available')) {
        return new Response(
          JSON.stringify({
            archived_snapshots: {
              closest: { available: true, url: 'https://web.archive.org/web/20261201000000/' + meeshoUrl, timestamp: '20261201000000' },
            },
          }),
          { status: 200 }
        );
      }
      if (u.includes('web.archive.org/web/')) {
        return new Response(makeBlinkitProductHtml(), { status: 200, headers: { 'content-type': 'text/html' } });
      }
      throw new Error(`Unexpected URL: ${u}`);
    }) as typeof fetch,
  });
  assert.equal(wbRes.ok, true);
  assert.equal(wbRes.source, 'wayback');
  assert.equal(wbRes.payload?.canonicalUrl, meeshoUrl);
});


