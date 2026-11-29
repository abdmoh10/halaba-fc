/**
 * Cloudflare Pages Function: /api/latest-apk
 * Serves self-hosted APK metadata from /apk-manifest.json on Cloudflare Pages,
 * removing any dependency on public GitHub Releases so the repository can stay private.
 * Supports ?download=1 or ?download=true to issue an immediate 302 redirect
 * directly to the hosted APK asset.
 */

interface ApkInfo {
  downloadUrl: string;
  fileName: string;
  version: string;
  sizeBytes: number;
  sizeFormatted: string;
  publishedAt: string;
  cachedAt: number;
  fromCache?: boolean;
}

interface PagesAssetsFetcher {
  fetch: (input: Request | string) => Promise<Response>;
}

// In-isolate cache with 5-minute TTL
let cachedApkInfo: ApkInfo | null = null;

export async function onRequestGet(context: {
  request: Request;
  env?: { ASSETS?: PagesAssetsFetcher };
}): Promise<Response> {
  const url = new URL(context.request.url);
  const shouldDownload = url.searchParams.get('download') === '1' || url.searchParams.get('download') === 'true';
  const now = Date.now();

  const jsonHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=300, s-maxage=300',
  };

  const defaultApk: ApkInfo = {
    downloadUrl: new URL('/HalabaCityFC-v1.0-debug.apk', url.origin).toString(),
    fileName: 'HalabaCityFC-v1.0-debug.apk',
    version: 'v1.0.32',
    sizeBytes: 4254016,
    sizeFormatted: '4.1 MB',
    publishedAt: '2026-11-28T09:15:00Z',
    cachedAt: now,
  };

  if (cachedApkInfo && now - cachedApkInfo.cachedAt < 5 * 60 * 1000) {
    if (shouldDownload) {
      return Response.redirect(cachedApkInfo.downloadUrl, 302);
    }
    return new Response(
      JSON.stringify({ success: true, ...cachedApkInfo, fromCache: true }),
      { status: 200, headers: jsonHeaders }
    );
  }

  try {
    const manifestUrl = new URL('/apk-manifest.json', url.origin).toString();
    const manifestRes = context.env?.ASSETS
      ? await context.env.ASSETS.fetch(new Request(manifestUrl))
      : await fetch(manifestUrl);

    if (manifestRes.ok) {
      const manifest: any = await manifestRes.json();
      const rawFileName = typeof manifest?.fileName === 'string' && manifest.fileName.trim()
        ? manifest.fileName.trim()
        : defaultApk.fileName;
      const rawDownloadUrl = typeof manifest?.downloadUrl === 'string' && manifest.downloadUrl.trim()
        ? manifest.downloadUrl.trim()
        : `/${rawFileName}`;
      const resolvedDownloadUrl = rawDownloadUrl.startsWith('http')
        ? rawDownloadUrl
        : new URL(rawDownloadUrl.startsWith('/') ? rawDownloadUrl : `/${rawDownloadUrl}`, url.origin).toString();

      const sizeBytes = typeof manifest?.sizeBytes === 'number' && manifest.sizeBytes > 0
        ? manifest.sizeBytes
        : defaultApk.sizeBytes;
      const sizeFormatted = typeof manifest?.sizeFormatted === 'string' && manifest.sizeFormatted.trim()
        ? manifest.sizeFormatted.trim()
        : `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;

      cachedApkInfo = {
        downloadUrl: resolvedDownloadUrl,
        fileName: rawFileName,
        version: typeof manifest?.version === 'string' && manifest.version.trim()
          ? manifest.version.trim()
          : defaultApk.version,
        sizeBytes,
        sizeFormatted,
        publishedAt: typeof manifest?.publishedAt === 'string' && manifest.publishedAt.trim()
          ? manifest.publishedAt.trim()
          : defaultApk.publishedAt,
        cachedAt: now,
      };
    }
  } catch (err: any) {
    console.warn('[LatestAPK] Error reading self-hosted /apk-manifest.json:', err?.message || err);
  }

  const finalApk = cachedApkInfo || defaultApk;

  if (shouldDownload) {
    return Response.redirect(finalApk.downloadUrl, 302);
  }

  return new Response(
    JSON.stringify({
      success: true,
      ...finalApk,
    }),
    { status: 200, headers: jsonHeaders }
  );
}

export const onRequest = onRequestGet;
