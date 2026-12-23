import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  canonicalAttachmentFingerprint,
  classifyYtDlpDownloadFailure,
  cleanMediaUrlEntities,
  computeSeparatedStatuses,
  processAttachmentQueue,
  resolveUniversalBudgets,
  safeDownloadAttachmentAsset,
  type MediaAttachment,
  type MissingAttachmentDiagnostics,
} from '../server-media-adapters.ts';

function makeAtt(idx: number, sourceUrl: string): MediaAttachment {
  return {
    order_index: idx,
    media_type: 'image',
    mime_type: 'image/jpeg',
    width: null,
    height: null,
    duration_seconds: null,
    file_size_bytes: null,
    source_url: sourceUrl,
    local_rel_path: null,
    title_or_alt: `Item ${idx + 1}`,
    provenance: 'html_article_parser:media_ref',
    download_state: 'queued',
    download_error: null,
    skip_reason: null,
    attempt_count: 0,
    last_attempt_at: null,
    sha256: null,
  };
}

test('1. Redirect chain & incorrect content-type diagnostics + SSRF redirect blocking', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch3-redir-'));
  const origFetch = globalThis.fetch;
  try {
    // a) Public URL redirects 302 -> HTML login/SPA page -> rejected with content-type, title & redirect chain
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url || String(input);
      if (url.includes('old-logo.png')) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://example.org/spa-shell' },
        });
      }
      return new Response('<!doctype html><html><head><title>Instagram</title></head><body>SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset="utf-8"' },
      });
    }) as typeof fetch;

    const htmlRes = await safeDownloadAttachmentAsset(
      'https://example.org/old-logo.png',
      tmpDir,
      13,
      4,
      'image'
    );
    assert.equal(htmlRes.ok, false);
    assert.match(htmlRes.error, /Incorrect content-type 'text\/html'/i);
    assert.match(htmlRes.error, /Instagram/);
    assert.match(htmlRes.error, /after redirect/i);

    // b) Public URL redirects 302 -> private loopback 127.0.0.1 -> blocked as policy_skipped (SSRF protection)
    globalThis.fetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'http://127.0.0.1:9000/internal.png' },
      })) as typeof fetch;

    const ssrfRedir = await safeDownloadAttachmentAsset(
      'https://example.org/evil-redir.png',
      tmpDir,
      13,
      0,
      'image'
    );
    assert.equal(ssrfRedir.ok, false);
    assert.equal('policy_skipped' in ssrfRedir && ssrfRedir.policy_skipped, true);
  } finally {
    globalThis.fetch = origFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2. Entity cleanup & CDN token-rotated fingerprint deduplication reuses saved files without duplicate downloads', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch3-cdn-'));
  try {
    assert.equal(
      cleanMediaUrlEntities('https://i.vimeocdn.com/video/452001751-d?f=webp&amp%3Bregion=us'),
      'https://i.vimeocdn.com/video/452001751-d?f=webp&region=us'
    );

    const oldUrl =
      'https://scontent-sin11-2.cdninstagram.com/v/t51/696068532_179665_n.jpg?_nc_gid=AAA&oh=OLDTOKEN&oe=1111';
    const rotatedUrl =
      'https://scontent-lax3-1.cdninstagram.com/v/t51/696068532_179665_n.jpg?_nc_gid=BBB&oh=NEWTOKEN&oe=2222';
    assert.equal(canonicalAttachmentFingerprint(oldUrl), canonicalAttachmentFingerprint(rotatedUrl));

    const savedRel = 'attachments/source_13/001_saved.jpg';
    fs.mkdirSync(path.join(tmpDir, 'attachments', 'source_13'), { recursive: true });
    const bytes = Buffer.from('existing-threads-avatar-bytes');
    fs.writeFileSync(path.join(tmpDir, savedRel), bytes);
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');

    const prevAtt = makeAtt(0, oldUrl);
    prevAtt.local_rel_path = savedRel;
    prevAtt.download_state = 'downloaded';
    prevAtt.file_size_bytes = bytes.length;
    prevAtt.sha256 = sha;

    let downloadAttempts = 0;
    const newAtt = makeAtt(0, rotatedUrl);
    const qRes = await processAttachmentQueue(
      [newAtt],
      13,
      tmpDir,
      'https://www.threads.com/@threads',
      resolveUniversalBudgets(),
      {
        downloadAssets: true,
        previousByUrl: new Map([[oldUrl, prevAtt]]),
        downloader: async () => {
          downloadAttempts += 1;
          return { ok: false, error: 'Should not have re-downloaded' };
        },
      }
    );

    assert.equal(downloadAttempts, 0, 'Rotated CDN token must reuse verified on-disk file');
    assert.equal(qRes.attachments[0].download_state, 'downloaded');
    assert.equal(qRes.attachments[0].local_rel_path, savedRel);
    assert.equal(qRes.attachments[0].sha256, sha);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3. Cooldown enforcement respects Retry-After and permits retry only after expiry', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch3-cd-'));
  const tmpDb = path.join(tmpDir, 'cd_test.db');
  const bridgePath = path.resolve(process.cwd(), 'scripts', 'bridge.py');
  const runBridge = (payload: Record<string, unknown>) =>
    JSON.parse(
      execFileSync('python3', [bridgePath], {
        input: JSON.stringify(payload),
        env: { ...process.env, HIKIDASHI_DB: tmpDb },
        encoding: 'utf-8',
      }).trim()
    );

  try {
    // Active cooldown blocks repeated calls
    const setCd = runBridge({
      op: 'set_domain_cooldown',
      domain: 'tumblr',
      retry_after_seconds: 1200,
      reason: 'gallery_dl_rate_limited',
      last_error: 'Daily API rate limit exceeded',
    });
    assert.equal(setCd.ok, true);
    const activeCheck = runBridge({ op: 'get_domain_cooldown', domain: 'tumblr' });
    assert.equal(activeCheck.active, true);
    assert.ok(activeCheck.cooldown.remaining_seconds > 1100);

    // Simulate elapsed cooldown_until in the past -> get_domain_cooldown reports active=false (eligible for retry)
    execFileSync('python3', [
      '-c',
      `import sqlite3, sys; c = sqlite3.connect(sys.argv[1]); c.execute("UPDATE universal_domain_cooldowns SET cooldown_until = 1000 WHERE domain='tumblr'"); c.commit(); c.close()`,
      tmpDb,
    ]);
    const expiredCheck = runBridge({ op: 'get_domain_cooldown', domain: 'tumblr' });
    assert.equal(expiredCheck.ok, true);
    assert.equal(expiredCheck.active, false);
    assert.equal(expiredCheck.cooldown.remaining_seconds, 0);

    // Clearing cooldown after successful post-expiry retry
    const cleared = runBridge({ op: 'clear_domain_cooldown', domain: 'tumblr' });
    assert.equal(cleared.ok, true);
    const postClear = runBridge({ op: 'get_domain_cooldown', domain: 'tumblr' });
    assert.equal(postClear.active, false);
    assert.equal(postClear.cooldown, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. Separated statuses honestly report partial for bot-challenged YouTube, auth-gated Vimeo, and failed attachment #4', () => {
  const thumbAtt = makeAtt(0, 'https://i.ytimg.com/vi_webp/aqz-KE-bpKQ/maxresdefault.webp');
  thumbAtt.download_state = 'downloaded';
  thumbAtt.local_rel_path = 'attachments/source_8/001_image.webp';
  thumbAtt.provenance = 'yt_dlp:Youtube:thumbnail';

  const baseDiag: MissingAttachmentDiagnostics = {
    initial_html_media_urls_found: 0,
    yt_dlp_checked: true,
    yt_dlp_outcome: 'bot_challenge:Sign in to confirm',
    gallery_dl_checked: false,
    gallery_dl_outcome: 'not_applicable',
    playwright_checked: false,
    playwright_outcome: 'not_needed',
    access_classification: 'bot_challenge',
    media_absence_verdict: 'media_extracted',
    notes: [],
  };

  // YouTube bot check with thumbnail only -> never fully_extracted
  const ytStatuses = computeSeparatedStatuses({
    sourceType: 'video',
    mTitle: 'Big Buck Bunny',
    mAuthor: 'Blender',
    mDesc: 'Short film',
    mThumb: thumbAtt.source_url,
    webPayload: null,
    attachments: [thumbAtt],
    summary: {
      total_discovered: 1,
      downloaded_count: 1,
      queued_count: 0,
      skipped_policy_count: 0,
      unavailable_stream_count: 0,
      failed_count: 0,
      total_saved_bytes: 135454,
      disk_free_bytes: 10_000_000_000,
    },
    authRequired: false,
    blockedExternal: true,
    rateLimited: false,
    diag: baseDiag,
  });
  assert.equal(ytStatuses.metadata_status, 'extracted');
  assert.equal(ytStatuses.attachment_discovery_status, 'partial');
  assert.equal(ytStatuses.media_persistence_status, 'blocked_external');
  assert.equal(ytStatuses.overall_status, 'partial');

  // Auth-gated Vimeo with oEmbed metadata + thumbnail only -> authentication_required persistence, partial overall
  const vimeoStatuses = computeSeparatedStatuses({
    sourceType: 'video',
    mTitle: 'Private Vimeo Clip',
    mAuthor: 'Creator',
    mDesc: 'Requires login',
    mThumb: 'https://i.vimeocdn.com/video/123.jpg',
    webPayload: null,
    attachments: [{ ...thumbAtt, provenance: 'vimeo_oembed:thumbnail' }],
    summary: {
      total_discovered: 1,
      downloaded_count: 1,
      queued_count: 0,
      skipped_policy_count: 0,
      unavailable_stream_count: 0,
      failed_count: 0,
      total_saved_bytes: 25102,
      disk_free_bytes: 10_000_000_000,
    },
    authRequired: true,
    blockedExternal: false,
    rateLimited: false,
    diag: {
      ...baseDiag,
      access_classification: 'authentication_required',
      yt_dlp_outcome: 'authentication_required:login required',
    },
  });
  assert.equal(vimeoStatuses.metadata_status, 'extracted');
  assert.equal(vimeoStatuses.attachment_discovery_status, 'partial');
  assert.equal(vimeoStatuses.media_persistence_status, 'authentication_required');
  assert.equal(vimeoStatuses.overall_status, 'partial');
});

test('5. Distinct stp size variants keep distinct fingerprints and never alias to one file', () => {
  const s640 = 'https://scontent-sin11-2.cdninstagram.com/v/t51/123_n.jpg?stp=dst-jpg_s640x640_tt6&_nc_gid=A&oh=1&oe=2';
  const s320 = 'https://scontent-sin11-2.cdninstagram.com/v/t51/123_n.jpg?stp=dst-jpg_s320x320_tt6&_nc_gid=B&oh=3&oe=4';
  const s150 = 'https://scontent-sin11-2.cdninstagram.com/v/t51/123_n.jpg?stp=dst-jpg_s150x150_tt6&_nc_gid=C&oh=5&oe=6';

  assert.notEqual(canonicalAttachmentFingerprint(s640), canonicalAttachmentFingerprint(s320));
  assert.notEqual(canonicalAttachmentFingerprint(s320), canonicalAttachmentFingerprint(s150));
  assert.notEqual(canonicalAttachmentFingerprint(s640), canonicalAttachmentFingerprint(s150));
});

test('6. yt-dlp DRM error in stderr is classified unavailable_stream without false --max-filesize match from CLI args', () => {
  const cmdWithMaxFlag = 'Command failed: bin/yt-dlp --max-filesize 220M -f hls-720 https://player.vimeo.com/video/76979871';
  const drmRes = classifyYtDlpDownloadFailure('ERROR: This format is DRM protected', cmdWithMaxFlag, 220);
  assert.equal(drmRes.download_state, 'unavailable_stream');
  assert.equal(drmRes.is_drm, true);
  assert.equal(drmRes.skip_reason, null);
  assert.match(drmRes.download_error || '', /DRM-protected/i);

  const realCapRes = classifyYtDlpDownloadFailure('ERROR: File is larger than max-filesize (230686720 bytes)', cmdWithMaxFlag, 220);
  assert.equal(realCapRes.download_state, 'skipped_policy');
  assert.equal(realCapRes.is_drm, false);
  assert.match(realCapRes.skip_reason || '', /220MB/);

  const drmStream = makeAtt(0, 'https://player.vimeo.com/video/76979871');
  drmStream.media_type = 'video';
  drmStream.download_state = 'unavailable_stream';
  drmStream.download_error = drmRes.download_error;
  const thumb = makeAtt(1, 'https://i.vimeocdn.com/video/452001751-d.jpg');
  thumb.download_state = 'downloaded';
  thumb.local_rel_path = 'attachments/source_21/002_thumb.jpg';

  const st = computeSeparatedStatuses({
    sourceType: 'video',
    mTitle: 'The New Vimeo Player (You Know, For Videos)',
    mAuthor: 'Vimeo',
    mDesc: 'Vimeo oEmbed description',
    mThumb: thumb.source_url,
    webPayload: null,
    attachments: [drmStream, thumb],
    summary: {
      total_discovered: 2,
      downloaded_count: 1,
      queued_count: 0,
      skipped_policy_count: 0,
      unavailable_stream_count: 1,
      failed_count: 0,
      total_saved_bytes: 25102,
      disk_free_bytes: 10_000_000_000,
    },
    authRequired: false,
    blockedExternal: true,
    rateLimited: false,
    diag: {
      initial_html_media_urls_found: 0,
      yt_dlp_checked: true,
      yt_dlp_outcome: 'blocked_external:Stream is DRM-protected (cbcs/encrypted)',
      gallery_dl_checked: false,
      gallery_dl_outcome: 'not_applicable',
      playwright_checked: false,
      playwright_outcome: 'not_needed',
      access_classification: 'blocked_external',
      media_absence_verdict: 'media_extracted',
      notes: [],
    },
  });
  assert.equal(st.metadata_status, 'extracted');
  assert.equal(st.media_persistence_status, 'partial');
  assert.equal(st.overall_status, 'partial');
});

