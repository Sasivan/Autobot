import { isCloudFallbackConfigured } from './server-cloud-fallback.ts';

export type RoutingPriorityTier =
  | 'tier_1_direct_extract'
  | 'tier_2_public_api_oembed'
  | 'tier_3_media_cli'
  | 'tier_4_cloud_fallback';

export type AdapterAuthRequirement = 'none' | 'optional_public_token' | 'session_required';

export interface RegisteredAdapterEntry {
  id: string;
  label: string;
  priorityTier: RoutingPriorityTier;
  authRequirement: AdapterAuthRequirement;
  platforms: string[];
  available: (env?: NodeJS.ProcessEnv) => boolean;
}

export const UNIVERSAL_ADAPTER_REGISTRY: RegisteredAdapterEntry[] = [
  {
    id: 'direct-http-readability',
    label: 'Direct HTTP + Readability + linkedom',
    priorityTier: 'tier_1_direct_extract',
    authRequirement: 'none',
    platforms: ['*'],
    available: () => true,
  },
  {
    id: 'public-oembed-syndication',
    label: 'Public oEmbed & Syndication Adapters',
    priorityTier: 'tier_2_public_api_oembed',
    authRequirement: 'none',
    platforms: ['youtube', 'vimeo', 'x', 'rumble', 'tumblr', 'deviantart', 'tiktok', 'imgur', 'dailymotion', 'bluesky'],
    available: () => true,
  },
  {
    id: 'media-cli-ytdlp-gallerydl',
    label: 'yt-dlp + gallery-dl + ffmpeg',
    priorityTier: 'tier_3_media_cli',
    authRequirement: 'none',
    platforms: [
      'youtube', 'instagram', 'facebook', 'reddit', 'x', 'threads', 'tiktok', 'pinterest',
      'tumblr', 'flickr', 'deviantart', 'pixiv', 'imgur', 'vimeo', 'dailymotion',
      'twitch', 'soundcloud', 'bilibili', 'rumble', 'peertube', 'bluesky',
    ],
    available: () => true,
  },
  {
    id: 'cloud-fallback',
    label: 'Free-Tier Cloud Fallback Chain (ScrapingAnt, Apify, ZenRows, Bright Data, Cloudflare, Firecrawl)',
    priorityTier: 'tier_4_cloud_fallback',
    authRequirement: 'optional_public_token',
    platforms: ['*'],
    available: (env) => isCloudFallbackConfigured(env),
  },
];

export function listRegisteredAdapters(env: NodeJS.ProcessEnv = process.env) {
  return UNIVERSAL_ADAPTER_REGISTRY.map((entry) => ({
    id: entry.id,
    label: entry.label,
    priorityTier: entry.priorityTier,
    authRequirement: entry.authRequirement,
    platforms: entry.platforms,
    available: entry.available(env),
  }));
}

export function selectAdaptersForTarget(
  platform: string,
  env: NodeJS.ProcessEnv = process.env
) {
  const norm = (platform || 'web').toLowerCase();
  const tierOrder: Record<RoutingPriorityTier, number> = {
    tier_1_direct_extract: 1,
    tier_2_public_api_oembed: 2,
    tier_3_media_cli: 3,
    tier_4_cloud_fallback: 4,
  };
  return listRegisteredAdapters(env)
    .filter((entry) => entry.platforms.includes('*') || entry.platforms.includes(norm))
    .sort((a, b) => tierOrder[a.priorityTier] - tierOrder[b.priorityTier]);
}
