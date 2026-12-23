import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computeSeparatedStatuses,
  processAttachmentQueue,
  resolveUniversalBudgets,
  retryMissingUniversalAttachments,
  safeDownloadAttachmentAsset,
  selectBestFormatWithinBudget,
  type MediaAttachment,
  type MissingAttachmentDiagnostics,
  type UniversalMediaResult,
} from '../server-media-adapters.ts';

function makeAttachment(idx: number, url: string, type: 'image' | 'video' | 'audio' = 'image'): MediaAttachment {
  return {
    order_index: idx,
    media_type: type,
    mime_type: type === 'image' ? 'image/jpeg' : type === 'audio' ? 'audio/mpeg' : 'video/mp4',
    width: type === 'image' ? 1200 : null,
    height: type === 'image' ? 800 : null,
    duration_seconds: type === 'video' ? 120 : null,
    file_size_bytes: null,
    source_url: url,
    local_rel_path: null,
    title_or_alt: `Asset ${idx + 1}`,
    provenance: 'test_fixture:gallery',
    download_state: 'queued',
    download_error: null,
    skip_reason: null,
    attempt_count: 0,
    last_attempt_at: null,
    sha256: null,
  };
}

function makeFakeDownloader(
  mediaLabDir: string,
  calls: string[],
  behavior: (url: string) => { fail?: string; policySkip?: string; sizeBytes?: number }
): typeof safeDownloadAttachmentAsset {
  return async (rawUrl, _dir, sourceId, orderIndex, expectedType) => {
    calls.push(rawUrl);
    const outcome = behavior(rawUrl);
    if (outcome.policySkip) {
      return { ok: false, policy_skipped: true, error: outcome.policySkip };
    }
    if (outcome.fail) {
      return { ok: false, error: outcome.fail };
    }
    const size = outcome.sizeBytes ?? 128;
    const buf = Buffer.alloc(size, (orderIndex % 200) + 1);
    const attachDir = path.join(mediaLabDir, 'attachments', `source_${sourceId}`);
    fs.mkdirSync(attachDir, { recursive: true });
    const rel = path.join('attachments', `source_${sourceId}`, `${String(orderIndex + 1).padStart(3, '0')}_test.jpg`);
    fs.writeFileSync(path.join(mediaLabDir, rel), buf);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    return {
      ok: true,
      reused: false,
      local_rel_path: rel,
      mime_type: expectedType === 'image' ? 'image/jpeg' : 'video/mp4',
      file_size_bytes: size,
      width: 100,
      height: 100,
      duration_seconds: null,
      sha256,
    };
  };
}

test('1. Queue recovery: resumable batch processing completes remaining items without repeating saved ones', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch2-queue-'));
  try {
    const urls = Array.from({ length: 12 }, (_, i) => `https://cdn.example.com/item_${i + 1}.jpg`);
    const initialAtts = urls.map((u, i) => makeAttachment(i, u));
    const budgets = resolveUniversalBudgets({ download_batch_size: 5, max_queue_items: 50 });
    const callsBatch1: string[] = [];

    const b1 = await processAttachmentQueue(initialAtts, 101, tmpDir, 'https://example.com/post', budgets, {
      downloadAssets: true,
      downloader: makeFakeDownloader(tmpDir, callsBatch1, () => ({ sizeBytes: 1024 })),
    });

    assert.equal(b1.summary.total_discovered, 12, 'All 12 attachments must remain persisted');
    assert.equal(b1.summary.downloaded_count, 5, 'Batch 1 downloads 5 items');
    assert.equal(b1.summary.queued_count, 7, 'Remaining 7 items stay queued');
    assert.equal(callsBatch1.length, 5);

    const callsBatch2: string[] = [];
    const b2 = await processAttachmentQueue(b1.attachments, 101, tmpDir, 'https://example.com/post', budgets, {
      downloadAssets: true,
      previousByUrl: new Map(b1.attachments.map((a) => [a.source_url, a])),
      downloader: makeFakeDownloader(tmpDir, callsBatch2, () => ({ sizeBytes: 1024 })),
    });

    assert.equal(b2.summary.downloaded_count, 10);
    assert.equal(b2.summary.queued_count, 2);
    assert.equal(callsBatch2.length, 5, 'Must NOT re-download first 5 files');
    assert.deepEqual(callsBatch2, urls.slice(5, 10));

    const callsBatch3: string[] = [];
    const b3 = await processAttachmentQueue(b2.attachments, 101, tmpDir, 'https://example.com/post', budgets, {
      downloadAssets: true,
      previousByUrl: new Map(b2.attachments.map((a) => [a.source_url, a])),
      downloader: makeFakeDownloader(tmpDir, callsBatch3, () => ({ sizeBytes: 1024 })),
    });

    assert.equal(b3.summary.downloaded_count, 12);
    assert.equal(b3.summary.queued_count, 0);
    assert.equal(callsBatch3.length, 2);
    assert.deepEqual(callsBatch3, urls.slice(10, 12));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2. Duplicate prevention & missing attachment retry preserves already-saved files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch2-dedupe-'));
  try {
    const attachDir = path.join(tmpDir, 'attachments', 'source_202');
    fs.mkdirSync(attachDir, { recursive: true });
    const preSavedRel = 'attachments/source_202/001_existing.jpg';
    const preSavedBytes = Buffer.from('verified-existing-image-payload');
    fs.writeFileSync(path.join(tmpDir, preSavedRel), preSavedBytes);
    const expectedSha = crypto.createHash('sha256').update(preSavedBytes).digest('hex');

    const att1 = makeAttachment(0, 'https://cdn.example.com/already.jpg');
    att1.local_rel_path = preSavedRel;
    att1.download_state = 'downloaded';
    att1.attempt_count = 1;

    const att2 = makeAttachment(1, 'https://cdn.example.com/missing.jpg');
    att2.download_state = 'failed';
    att2.download_error = 'HTTP 503';
    att2.attempt_count = 1;

    const dlCalls: string[] = [];
    const budgets = resolveUniversalBudgets({ download_batch_size: 20 });
    const res = await processAttachmentQueue([att1, att2], 202, tmpDir, 'https://example.com', budgets, {
      downloadAssets: true,
      previousByUrl: new Map([[att1.source_url, att1]]),
      downloader: makeFakeDownloader(tmpDir, dlCalls, () => ({ sizeBytes: 512 })),
    });

    assert.deepEqual(dlCalls, ['https://cdn.example.com/missing.jpg'], 'Already-saved file must not be downloaded again');
    assert.equal(res.attachments[0].local_rel_path, preSavedRel);
    assert.equal(res.attachments[0].sha256, expectedSha);
    assert.equal(res.attachments[0].download_state, 'downloaded');
    assert.equal(res.attachments[1].download_state, 'downloaded');
    assert.equal(res.attachments[1].attempt_count, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3. Partial download with HTTP 404 attachment is honestly marked partial (never fully_extracted)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch2-partial-'));
  try {
    const atts = [
      makeAttachment(0, 'https://cdn.example.com/ok1.jpg'),
      makeAttachment(1, 'https://cdn.example.com/gone404.jpg'),
      makeAttachment(2, 'https://cdn.example.com/ok2.jpg'),
    ];
    const budgets = resolveUniversalBudgets();
    const qRes = await processAttachmentQueue(atts, 303, tmpDir, 'https://threads.com/post', budgets, {
      downloadAssets: true,
      downloader: makeFakeDownloader(tmpDir, [], (u) => (u.includes('gone404') ? { fail: 'HTTP 404' } : { sizeBytes: 256 })),
    });

    assert.equal(qRes.summary.total_discovered, 3);
    assert.equal(qRes.summary.downloaded_count, 2);
    assert.equal(qRes.summary.failed_count, 1);
    assert.equal(qRes.attachments[1].download_state, 'failed');
    assert.equal(qRes.attachments[1].download_error, 'HTTP 404');

    const statuses = computeSeparatedStatuses({
      sourceType: 'social_post',
      mTitle: 'Threads post',
      mAuthor: '@author',
      mDesc: 'Post body text',
      mThumb: atts[0].source_url,
      webPayload: {
        status: 'extracted',
        provider: 'trafilatura',
        title: 'Threads post',
        author: '@author',
        site_name: 'Threads',
        canonical_url: 'https://threads.com/post',
        published_at: null,
        language: 'en',
        excerpt: 'Post text',
        clean_text: 'This is a social post with plenty of words so text status counts as extracted cleanly.',
        word_count: 18,
        reading_time_min: 1,
        structure_json: { headings: [], paragraph_count: 1, list_item_count: 0, code_block_count: 0, table_count: 0 },
        links_json: [],
        media_refs_json: [],
        social_meta_json: null,
        provenance_json: {},
        http_status: 200,
        final_url: 'https://threads.com/post',
        cache_ttl_seconds: 86400,
        cached_until: 0,
        extracted_at: 0,
        last_checked_at: 0,
        last_error: null,
        preserved_previous: false,
      },
      attachments: qRes.attachments,
      summary: qRes.summary,
      authRequired: false,
      blockedExternal: false,
      rateLimited: false,
      diag: {
        initial_html_media_urls_found: 3,
        yt_dlp_checked: false,
        yt_dlp_outcome: 'not_applicable',
        gallery_dl_checked: false,
        gallery_dl_outcome: 'not_applicable',
        playwright_checked: false,
        playwright_outcome: 'not_needed',
        access_classification: 'ok',
        media_absence_verdict: 'media_extracted',
        notes: [],
      },
    });

    assert.equal(statuses.metadata_status, 'extracted');
    assert.equal(statuses.text_status, 'extracted');
    assert.equal(statuses.attachment_discovery_status, 'discovered');
    assert.equal(statuses.media_persistence_status, 'partial');
    assert.equal(statuses.overall_status, 'partial');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. Policy budgets: per-file size, capture byte cap, and video duration limits reject oversized media honestly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch2-budget-'));
  try {
    // a) Capture byte cap leaves 2nd file skipped_policy without discarding
    const budgets = resolveUniversalBudgets({
      max_image_bytes: 100_000,
      max_capture_bytes: 70_000,
      download_batch_size: 20,
    });
    const atts = [
      makeAttachment(0, 'https://cdn.example.com/a1.jpg'),
      makeAttachment(1, 'https://cdn.example.com/a2.jpg'),
    ];
    const qRes = await processAttachmentQueue(atts, 404, tmpDir, 'https://example.com', budgets, {
      downloadAssets: true,
      downloader: makeFakeDownloader(tmpDir, [], (u) =>
        u.includes('a1') ? { sizeBytes: 69_500 } : { sizeBytes: 5_000 }
      ),
    });
    assert.equal(qRes.summary.downloaded_count, 1);
    assert.equal(qRes.summary.skipped_policy_count, 1);
    assert.equal(qRes.attachments[1].download_state, 'skipped_policy');
    assert.match(qRes.attachments[1].skip_reason || '', /byte budget/i);

    // b) Video format selection respects max_video_bytes and flags oversized stream
    const formats = [
      { format_id: 'hls-1080', protocol: 'm3u8_native', url: 'https://cdn.example.com/1080.m3u8', height: 1080, tbr: 4000, vcodec: 'h264', acodec: 'aac' },
      { format_id: 'hls-360', protocol: 'm3u8_native', url: 'https://cdn.example.com/360.m3u8', height: 360, tbr: 800, vcodec: 'h264', acodec: 'aac' },
    ];
    const pickedOk = selectBestFormatWithinBudget(formats, false, 100, 15 * 1024 * 1024);
    assert.equal(pickedOk.skippedBySize, false);
    assert.equal(pickedOk.format?.format_id, 'hls-360');

    const pickedOver = selectBestFormatWithinBudget(formats, false, 100, 2 * 1024 * 1024);
    assert.equal(pickedOver.skippedBySize, true);
    assert.match(pickedOver.skipNote || '', /exceeds configured max_video_bytes/i);

    // c) SSRF loopback URL rejected cleanly by safeDownloadAttachmentAsset as policy_skipped
    const ssrfRes = await safeDownloadAttachmentAsset('http://127.0.0.1:8080/secret.jpg', tmpDir, 404, 0, 'image');
    assert.equal(ssrfRes.ok, false);
    assert.equal('policy_skipped' in ssrfRes && ssrfRes.policy_skipped, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. Separated statuses & stream-descriptor-only video NEVER claim downloaded or fully_extracted', () => {
  const videoDesc = makeAttachment(0, 'https://video.example.com/stream.m3u8', 'video');
  videoDesc.download_state = 'unavailable_stream';
  const thumbImg = makeAttachment(1, 'https://video.example.com/thumb.jpg', 'image');
  thumbImg.download_state = 'downloaded';
  thumbImg.local_rel_path = 'attachments/source_505/thumb.jpg';

  const diag: MissingAttachmentDiagnostics = {
    initial_html_media_urls_found: 0,
    yt_dlp_checked: true,
    yt_dlp_outcome: 'bot_challenge:Sign in to confirm you’re not a bot',
    gallery_dl_checked: false,
    gallery_dl_outcome: 'not_applicable',
    playwright_checked: false,
    playwright_outcome: 'not_needed',
    access_classification: 'bot_challenge',
    media_absence_verdict: 'media_extracted',
    notes: [],
  };

  // Descriptor-only video + downloaded thumbnail must NEVER be fully_extracted
  const statusesDescriptor = computeSeparatedStatuses({
    sourceType: 'video',
    mTitle: 'Protected Video',
    mAuthor: 'Channel',
    mDesc: 'Description',
    mThumb: thumbImg.source_url,
    webPayload: null,
    attachments: [videoDesc, thumbImg],
    summary: {
      total_discovered: 2,
      downloaded_count: 1,
      queued_count: 0,
      skipped_policy_count: 0,
      unavailable_stream_count: 1,
      failed_count: 0,
      total_saved_bytes: 12000,
      disk_free_bytes: 10_000_000_000,
    },
    authRequired: false,
    blockedExternal: true,
    rateLimited: false,
    diag,
  });

  assert.equal(statusesDescriptor.metadata_status, 'extracted');
  assert.equal(statusesDescriptor.text_status, 'unavailable');
  assert.equal(statusesDescriptor.attachment_discovery_status, 'partial');
  assert.equal(statusesDescriptor.media_persistence_status, 'partial');
  assert.equal(statusesDescriptor.overall_status, 'partial');

  // Fully downloaded video + thumbnail CAN be fully_extracted
  const videoSaved = { ...videoDesc, download_state: 'downloaded' as const, local_rel_path: 'attachments/source_505/001_ytdlp.mp4' };
  const statusesComplete = computeSeparatedStatuses({
    sourceType: 'video',
    mTitle: 'Open PeerTube Video',
    mAuthor: 'Creator',
    mDesc: 'Video desc',
    mThumb: thumbImg.source_url,
    webPayload: null,
    attachments: [videoSaved, thumbImg],
    summary: {
      total_discovered: 2,
      downloaded_count: 2,
      queued_count: 0,
      skipped_policy_count: 0,
      unavailable_stream_count: 0,
      failed_count: 0,
      total_saved_bytes: 5_000_000,
      disk_free_bytes: 10_000_000_000,
    },
    authRequired: false,
    blockedExternal: false,
    rateLimited: false,
    diag: { ...diag, access_classification: 'ok', yt_dlp_outcome: 'ok:2_items' },
  });

  assert.equal(statusesComplete.attachment_discovery_status, 'discovered');
  assert.equal(statusesComplete.media_persistence_status, 'complete');
  assert.equal(statusesComplete.overall_status, 'fully_extracted');
});

test('6. Bridge SQLite persistence & domain cooldowns round-trip cleanly in isolated DB', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch2-db-'));
  const tmpDb = path.join(tmpDir, 'test_hikidashi.db');
  const bridgePath = path.resolve(process.cwd(), 'scripts', 'bridge.py');
  const runBridge = (payload: Record<string, unknown>) => {
    const out = execFileSync('python3', [bridgePath], {
      input: JSON.stringify(payload),
      env: { ...process.env, HIKIDASHI_DB: tmpDb },
      encoding: 'utf-8',
    });
    return JSON.parse(out.trim());
  };

  try {
    // 1. Set, read, clear cooldown
    const setCd = runBridge({
      op: 'set_domain_cooldown',
      domain: 'tumblr',
      retry_after_seconds: 1800,
      reason: 'gallery_dl_rate_limited',
      last_error: 'Daily API rate limit exceeded',
    });
    assert.equal(setCd.ok, true);
    assert.equal(setCd.cooldown.domain, 'tumblr');

    const getCd = runBridge({ op: 'get_domain_cooldown', domain: 'tumblr' });
    assert.equal(getCd.ok, true);
    assert.equal(getCd.active, true);
    assert.ok(getCd.cooldown.remaining_seconds > 1700);

    // Seed synthetic capture + source id=999 in isolated tmpDb
    execFileSync('python3', [
      '-c',
      `import sqlite3, sys; c = sqlite3.connect(sys.argv[1]); c.execute("INSERT INTO captures(id, capture_key, input_kind, original_url, title, created_at, updated_at) VALUES (999, 'test_999', 'url', 'https://www.threads.com/@test/post/1', 'Test Capture', 1700000000, 1700000000)"); c.execute("INSERT INTO sources(id, capture_id, canonical_key, original_input, platform, source_type, normalized_url, classification_method, classified_at, updated_at) VALUES (999, 999, 'threads:test_999', 'https://www.threads.com/@test/post/1', 'threads', 'social_post', 'https://www.threads.com/@test/post/1', 'test', 1700000000, 1700000000)"); c.commit(); c.close()`,
      tmpDb,
    ]);

    // 2. Retry missing attachments preserves completed result via retryMissingUniversalAttachments
    const savedFileRel = 'attachments/source_999/001_saved.jpg';
    fs.mkdirSync(path.join(tmpDir, 'attachments', 'source_999'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, savedFileRel), Buffer.from('ok-image-data'));

    const existing: UniversalMediaResult = {
      source_id: 999,
      capture_id: 999,
      platform: 'threads',
      source_type: 'social_post',
      status: 'partial',
      metadata_status: 'extracted',
      text_status: 'extracted',
      attachment_discovery_status: 'discovered',
      media_persistence_status: 'partial',
      adapter_used: 'html_meta',
      metadata: {
        status: 'extracted',
        title: 'Sample',
        description: 'Desc',
        author: 'Author',
        author_url: null,
        site_name: 'Threads',
        canonical_url: 'https://www.threads.com/@test/post/1',
        published_at: null,
        language: 'en',
        thumbnail_url: 'https://cdn.example.com/1.jpg',
        http_status: 200,
        provenance: {},
      },
      text: {
        status: 'extracted',
        provider: 'trafilatura',
        clean_text: 'Enough words for extracted status across the retry missing attachment helper path.',
        excerpt: 'Enough words',
        word_count: 15,
        quality_score: 70,
        quality_tier: 'good',
        product: null,
        provenance: {},
      },
      images: [],
      video_audio: [],
      attachments: [
        {
          ...makeAttachment(0, 'https://cdn.example.com/1.jpg'),
          local_rel_path: savedFileRel,
          download_state: 'downloaded',
          file_size_bytes: 13,
        },
        {
          ...makeAttachment(1, 'http://127.0.0.1/blocked.jpg'),
          download_state: 'failed',
          download_error: 'transient',
        },
      ],
      diagnostics: {
        initial_html_media_urls_found: 2,
        yt_dlp_checked: false,
        yt_dlp_outcome: 'not_applicable',
        gallery_dl_checked: false,
        gallery_dl_outcome: 'not_applicable',
        playwright_checked: false,
        playwright_outcome: 'not_needed',
        access_classification: 'ok',
        media_absence_verdict: 'media_extracted',
        notes: [],
      },
      budgets: resolveUniversalBudgets(),
      persistence_summary: {
        total_discovered: 2,
        downloaded_count: 1,
        queued_count: 0,
        skipped_policy_count: 0,
        unavailable_stream_count: 0,
        failed_count: 1,
        total_saved_bytes: 13,
        disk_free_bytes: null,
      },
      media_count: 2,
      images_count: 2,
      video_audio_count: 0,
      text_word_count: 15,
      http_status: 200,
      final_url: 'https://www.threads.com/@test/post/1',
      last_error: 'transient',
      extracted_at: 1700000000,
      last_checked_at: 1700000000,
    };

    const retried = await retryMissingUniversalAttachments(existing, {
      callBridge: async (p) => ({ ok: true, code: 200, data: runBridge(p) }),
      mediaLabDir: tmpDir,
    });
    assert.equal(retried.attachments[0].download_state, 'downloaded');
    assert.equal(retried.attachments[0].local_rel_path, savedFileRel);
    assert.equal(retried.attachments[1].download_state, 'skipped_policy');
    assert.equal(retried.media_persistence_status, 'skipped_policy');
    assert.equal(retried.status, 'partial');

    const upserted = runBridge({ op: 'upsert_universal_media', ...retried });
    assert.equal(upserted.ok, true);
    assert.equal(upserted.item.media_persistence_status, 'skipped_policy');
    assert.equal(upserted.item.attachments.length, 2);

    const fetched = runBridge({ op: 'get_universal_media', source_id: 999 });
    assert.equal(fetched.ok, true);
    assert.equal(fetched.item.source_id, 999);
    assert.equal(fetched.item.attachments[1].download_state, 'skipped_policy');

    const cleared = runBridge({ op: 'clear_domain_cooldown', domain: 'tumblr' });
    assert.equal(cleared.ok, true);
    const getAfter = runBridge({ op: 'get_domain_cooldown', domain: 'tumblr' });
    assert.equal(getAfter.active, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
