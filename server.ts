import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  fetchOfficialSportsDbStandings,
  parseSportsDbMatchStatus,
  resolveAuthoritativeEplVenue,
  toProxiedBadgeUrl,
} from './cf-lib/sportsdb';
import { isAuthorizedClubAdmin, verifyFirebaseIdToken } from './cf-lib/firebaseAuth';
import { sanitizeImageUrl } from './cf-lib/d1';
import { checkSlidingRateLimit } from './cf-lib/rateLimit';
import {
  applySeoToHtmlString,
  buildEdgeSeoOutput,
  generateDynamicSitemapXml,
  loadEdgeClubSnapshot,
  resolveEdgeRoute,
} from './cf-lib/seo';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface PendingTransaction {
  tx_ref: string;
  amount: number | string;
  tier: string;
  type?: 'MEMBERSHIP' | 'SHOP_ORDER' | 'DONATION';
  fullName: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  cityOrRegion: string;
  dateOfBirth?: string;
  gender?: string;
  preferredLanguage?: string;
  photoUrl?: string;
  shopOrderDetails?: {
    itemId: string;
    itemName: string;
    size: string;
    streetAddress: string;
    city: string;
    subcityOrRegion: string;
  };
  donationDetails?: {
    purpose: string;
    supporterName: string;
  };
  status: 'PENDING' | 'SUCCESS' | 'FAILED';
  referenceNumber?: string;
  paymentMethod?: string;
  createdAt: string;
  verifiedAt?: string;
  isSandbox: boolean;
  verifyToken: string;
  chapaData?: any;
}

const MAX_PENDING_TRANSACTIONS = 5000;

// In-memory registry of transactions
const pendingTransactions = new Map<string, PendingTransaction>();

function storePendingTransaction(txRef: string, record: PendingTransaction): void {
  if (pendingTransactions.size >= MAX_PENDING_TRANSACTIONS) {
    const oldestKey = pendingTransactions.keys().next().value;
    if (oldestKey) {
      pendingTransactions.delete(oldestKey);
    }
  }
  pendingTransactions.set(txRef, record);
}

function safeTokenMatch(provided: unknown, expected: string): boolean {
  if (typeof provided !== 'string' || !provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const ALLOWED_CORS_ORIGIN_PATTERNS: RegExp[] = [
  /^https:\/\/(www\.)?halabacitysc\.com$/i,
  /^https:\/\/([a-z0-9-]+\.)?halaba-fc\.pages\.dev$/i,
  /^https:\/\/halaba-fc\.pages\.dev$/i,
  /^https:\/\/abdmalik0\.github\.io$/i,
  /^https?:\/\/localhost(:\d+)?$/i,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/i,
  /^capacitor:\/\/localhost$/i,
  /^ionic:\/\/localhost$/i,
  /^https:\/\/[a-z0-9-]+\.europe-west2\.run\.app$/i,
  /^https:\/\/ais-(?:dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i,
];

function isAllowedCorsOrigin(origin?: string): boolean {
  if (!origin) return true;
  return ALLOWED_CORS_ORIGIN_PATTERNS.some((pattern) => pattern.test(origin));
}

function resolveSafeCallbackBaseUrl(req: Request, port: number): string {
  const configuredBase = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');
  if (configuredBase && /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(configuredBase)) {
    return configuredBase;
  }

  const rawHost = String(req.get('host') || '').trim();
  const isAllowedHost =
    /^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i.test(rawHost) ||
    /^(?:www\.)?halabacitysc\.com$/i.test(rawHost) ||
    /^(?:[a-z0-9-]+\.)?halaba-fc\.pages\.dev$/i.test(rawHost) ||
    /^ais-(?:dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i.test(rawHost);

  if (!isAllowedHost) {
    return `http://localhost:${port}`;
  }

  const isLocal = /^(?:localhost|127\.0\.0\.1)/i.test(rawHost);
  const proto = isLocal && req.headers['x-forwarded-proto'] !== 'https' ? 'http' : 'https';
  return `${proto}://${rawHost}`;
}

function createExpressRateLimiter(scope: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const rawForwarded = String(req.headers['x-forwarded-for'] || '');
    const clientIp = rawForwarded.split(',')[0]?.trim() || req.ip || 'local';
    const result = checkSlidingRateLimit(`express:${scope}:${clientIp}`, maxRequests, windowMs);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: 'Too many requests. Please try again in a moment.',
        retryAfterSeconds: result.retryAfterSeconds,
      });
    }
    return next();
  };
}

async function isAdminBearerRequest(req: Request): Promise<{ ok: boolean; status: number; error?: string }> {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return { ok: false, status: 401, error: 'Authentication required. Missing Authorization header.' };
  }
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    return { ok: false, status: 401, error: 'Invalid Authorization header format.' };
  }
  try {
    const verified = await verifyFirebaseIdToken(match[1]);
    if (!verified.ok || !verified.user) {
      return { ok: false, status: 401, error: verified.reason || 'Invalid Firebase ID token.' };
    }
    if (!isAuthorizedClubAdmin(verified.user)) {
      return { ok: false, status: 403, error: 'Forbidden: Administrator privileges are required.' };
    }
    return { ok: true, status: 200 };
  } catch {
    return { ok: false, status: 401, error: 'Token verification failed.' };
  }
}

async function requireExpressAdminAuth(req: Request, res: Response, next: NextFunction) {
  const result = await isAdminBearerRequest(req);
  if (!result.ok) {
    return res.status(result.status).json({
      success: false,
      error: result.error,
    });
  }
  return next();
}

// Parse command-line flags (--port, -p, --host)
const cliArgs = process.argv.slice(2);
let cliPort: number | undefined;
let cliHost: string | undefined;
for (let i = 0; i < cliArgs.length; i++) {
  if (cliArgs[i] === '--port' || cliArgs[i] === '-p') {
    cliPort = parseInt(cliArgs[i + 1], 10);
  }
  if (cliArgs[i] === '--host') {
    cliHost = cliArgs[i + 1];
  }
}

// Global safety guards to prevent dev server crash
process.on('uncaughtException', (err) => {
  console.error('[Server Uncaught Exception]:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Server Unhandled Rejection]:', reason);
});

async function startServer() {
  const app = express();
  const PORT = cliPort || (process.env.PORT ? parseInt(process.env.PORT, 10) : 3000);
  const HOST = cliHost || process.env.HOST || '0.0.0.0';

  app.disable('x-powered-by');
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(self)');
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use(
    cors({
      origin(origin, callback) {
        if (isAllowedCorsOrigin(origin)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      credentials: true,
    })
  );
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  const paymentRateLimit = createExpressRateLimiter('payment', 30, 60_000);
  const publicProxyRateLimit = createExpressRateLimiter('proxy', 120, 60_000);

  // Serve static assets from public folder under root and subpaths
  app.use(express.static(path.join(__dirname, 'public')));
  app.use('/halaba-fc', express.static(path.join(__dirname, 'public')));
  app.use('/images', express.static(path.join(__dirname, 'public', 'images')));
  app.use('/halaba-fc/images', express.static(path.join(__dirname, 'public', 'images')));

  const CHAPA_SECRET_KEY = process.env.CHAPA_SECRET_KEY || '';
  const isChapaConfigured = Boolean(
    CHAPA_SECRET_KEY &&
    !CHAPA_SECRET_KEY.includes('sample_secret_key') &&
    CHAPA_SECRET_KEY.startsWith('CHASECK')
  );

  // Cache for GitHub APK release resolution (5 minute TTL)
  let cachedApkInfo: {
    downloadUrl: string;
    fileName: string;
    version: string;
    sizeBytes: number;
    sizeFormatted: string;
    publishedAt: string;
    cachedAt: number;
  } | null = null;

  // Free Over-The-Air Live Update endpoint for CapacitorUpdater
  app.get(['/api/update-check', '/update-check.json'], (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Content-Type', 'application/json');

    try {
      const filePath = path.join(__dirname, 'public', 'update-check.json');
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8');
        return res.send(raw);
      }
    } catch (e) {
      console.warn('[UpdateCheck] Failed reading update-check.json from disk:', e);
    }

    return res.json({
      version: '1.0.14',
      url: 'https://github.com/Abdmalik0/halaba-fc/releases/download/v1.0.14/dist.zip',
    });
  });

  /**
   * GET /api/latest-apk
   * Queries GitHub Releases for the latest .apk file from Abdmalik0/halaba-fc
   * Supports ?download=1 to immediately 302 redirect browser to direct APK download
   */
  app.get('/api/latest-apk', async (req: Request, res: Response) => {
    const shouldDownload = req.query.download === '1' || req.query.download === 'true';
    const now = Date.now();

    // Default fallback pointing to verified APK release on GitHub
    const defaultApk = {
      downloadUrl: 'https://github.com/Abdmalik0/halaba-fc/releases/download/v1.0/HalabaCityFC-v1.0-debug.apk',
      fileName: 'HalabaCityFC-v1.0-debug.apk',
      version: 'v1.0',
      sizeBytes: 23365247,
      sizeFormatted: '22.3 MB',
      publishedAt: '2026-10-29T10:00:00Z',
    };

    // Return cached info if fresh (< 5 mins)
    if (cachedApkInfo && now - cachedApkInfo.cachedAt < 5 * 60 * 1000) {
      if (shouldDownload) {
        return res.redirect(cachedApkInfo.downloadUrl);
      }
      return res.json({ success: true, ...cachedApkInfo, fromCache: true });
    }

    try {
      console.log('[LatestAPK] Querying GitHub API for latest APK release...');
      const ghRes = await fetch('https://api.github.com/repos/Abdmalik0/halaba-fc/releases', {
        headers: {
          'User-Agent': 'HalabaCityFC-App',
          Accept: 'application/vnd.github.v3+json',
        },
      });

      if (ghRes.ok) {
        const releases = await ghRes.json();
        if (Array.isArray(releases) && releases.length > 0) {
          for (const rel of releases) {
            const apkAsset = rel.assets?.find((a: any) =>
              typeof a?.name === 'string' && a.name.toLowerCase().endsWith('.apk')
            );

            if (
              apkAsset &&
              typeof apkAsset.browser_download_url === 'string' &&
              apkAsset.browser_download_url.startsWith('https://github.com/Abdmalik0/halaba-fc/releases/download/')
            ) {
              const sizeMB = (apkAsset.size / (1024 * 1024)).toFixed(1);
              cachedApkInfo = {
                downloadUrl: apkAsset.browser_download_url,
                fileName: apkAsset.name,
                version: rel.tag_name || 'v1.0',
                sizeBytes: apkAsset.size,
                sizeFormatted: `${sizeMB} MB`,
                publishedAt: apkAsset.updated_at || rel.published_at || new Date().toISOString(),
                cachedAt: now,
              };
              console.log(`[LatestAPK] Discovered latest APK: ${cachedApkInfo.fileName} (${cachedApkInfo.version}) -> ${cachedApkInfo.downloadUrl}`);
              break;
            }
          }
        }
      } else {
        console.warn(`[LatestAPK] GitHub API returned status ${ghRes.status}`);
      }
    } catch (err: any) {
      console.warn('[LatestAPK] Error fetching GitHub releases:', err.message);
    }

    const finalApk = cachedApkInfo || { ...defaultApk, cachedAt: now };

    if (shouldDownload) {
      return res.redirect(finalApk.downloadUrl);
    }

    return res.json({
      success: true,
      ...finalApk,
    });
  });

  /**
   * POST /api/initialize-payment
   * Initializes a Chapa transaction for membership, jersey shop checkout, or supporter donation.
   * Explicitly passes the dynamic amount directly into Chapa's payload.
   */
  app.post('/api/initialize-payment', paymentRateLimit, async (req: Request, res: Response) => {
    try {
      const {
        amount,
        tier,
        type = 'MEMBERSHIP',
        title,
        description,
        fullName,
        phone,
        email,
        cityOrRegion,
        dateOfBirth,
        gender,
        preferredLanguage,
        photoUrl,
        shopOrderDetails,
        donationDetails,
        tx_ref: customTxRef,
      } = req.body;

      const numericAmount = Number(amount);
      if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 1000000) {
        return res.status(400).json({
          success: false,
          error: 'A valid amount between 1 and 1,000,000 ETB is required for payment initialization.',
        });
      }

      if (typeof fullName !== 'string' || !fullName.trim() || typeof phone !== 'string' || !phone.trim()) {
        return res.status(400).json({
          success: false,
          error: 'Full name and phone number are required.',
        });
      }

      const safePhotoUrl = photoUrl ? sanitizeImageUrl(photoUrl, 900000) : '';
      if (photoUrl && safePhotoUrl === null) {
        return res.status(400).json({
          success: false,
          error: 'Invalid member photo format.',
        });
      }

      // Format names for Chapa
      const nameParts = fullName.trim().split(/\s+/);
      const firstName = nameParts[0] || 'Halaba';
      const lastName = nameParts.slice(1).join(' ') || 'Supporter';

      // Clean phone number (e.g. 09... or +251...)
      const cleanPhone = phone.trim().replace(/[^\d+]/g, '');

      const txPrefix = type === 'SHOP_ORDER' ? 'halaba-shop' : type === 'DONATION' ? 'halaba-donate' : 'halaba-tx';
      const normalizedCustomRef =
        typeof customTxRef === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(customTxRef.trim())
          ? customTxRef.trim()
          : '';
      const txRef = normalizedCustomRef || `${txPrefix}-${Date.now()}-${crypto.randomInt(1000, 9999)}`;

      if (pendingTransactions.has(txRef)) {
        return res.status(409).json({
          success: false,
          error: 'Transaction reference already exists.',
        });
      }

      const userEmail = typeof email === 'string' && email.includes('@') ? email.trim() : `supporter-${txRef.slice(-6)}@halabafc.et`;
      const baseUrl = resolveSafeCallbackBaseUrl(req, PORT);

      // Customization title and description based on transaction type
      let paymentTitle = title;
      let paymentDesc = description;

      if (!paymentTitle) {
        if (type === 'SHOP_ORDER') {
          paymentTitle = `Halaba FC Shop: ${shopOrderDetails?.itemName || 'Jersey Order'}`;
        } else if (type === 'DONATION') {
          paymentTitle = 'Halaba City FC Supporter Donation';
        } else {
          paymentTitle = `Halaba FC ${tier || 'Official'} Membership`;
        }
      }

      if (!paymentDesc) {
        if (type === 'SHOP_ORDER') {
          paymentDesc = `Merchandise order: ${shopOrderDetails?.itemName || 'Jersey'} (Size: ${shopOrderDetails?.size || 'Standard'}) - ${amount} ETB`;
        } else if (type === 'DONATION') {
          paymentDesc = `Club Donation: ${donationDetails?.purpose || 'General Club Support'} (${amount} ETB)`;
        } else {
          paymentDesc = `Membership registration fee (${amount} ETB)`;
        }
      }

      // Chapa payload with dynamic amount explicitly passed
      const chapaPayload = {
        amount: String(amount),
        currency: 'ETB',
        email: userEmail,
        first_name: firstName,
        last_name: lastName,
        phone_number: cleanPhone,
        tx_ref: txRef,
        callback_url: `${baseUrl}/api/verify-payment/${txRef}`,
        return_url: `${baseUrl}/?tx_ref=${txRef}&payment_completed=true&payment_type=${encodeURIComponent(String(type))}`,
        'customization[title]': paymentTitle,
        'customization[description]': paymentDesc,
      };

      console.log(`[Chapa Init] Initializing ${type} payment for tx_ref=${txRef}, amount=${amount} ETB, customer=${fullName}`);

      let checkoutUrl: string = '';
      let isSandbox = false;
      let chapaResponseData: any = null;

      if (isChapaConfigured) {
        try {
          const chapaRes = await fetch('https://api.chapa.co/v1/transaction/initialize', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${CHAPA_SECRET_KEY}`,
            },
            body: JSON.stringify(chapaPayload),
          });

          const chapaJson = await chapaRes.json();
          console.log('[Chapa Response]:', chapaJson);

          if (chapaRes.ok && chapaJson.status === 'success' && chapaJson.data?.checkout_url) {
            checkoutUrl = chapaJson.data.checkout_url;
            chapaResponseData = chapaJson.data;
          } else {
            console.warn('[Chapa API Warning]:', chapaJson.message || 'Falling back to sandbox simulator');
            isSandbox = true;
          }
        } catch (apiErr) {
          console.error('[Chapa API Network Error]:', apiErr);
          isSandbox = true;
        }
      } else {
        isSandbox = true;
      }

      if (isSandbox) {
        checkoutUrl = `/?chapa_modal=1&tx_ref=${txRef}&amount=${encodeURIComponent(String(amount))}&type=${encodeURIComponent(type)}&tier=${encodeURIComponent(tier || 'STANDARD')}`;
      }

      const verifyToken = crypto.randomUUID();

      // Store in pending transactions
      const transactionRecord: PendingTransaction = {
        tx_ref: txRef,
        amount: String(numericAmount),
        tier: tier || 'STANDARD',
        type,
        fullName: fullName.trim().slice(0, 160),
        firstName: firstName.slice(0, 80),
        lastName: lastName.slice(0, 80),
        email: userEmail.slice(0, 160),
        phone: cleanPhone.slice(0, 32),
        cityOrRegion: String(cityOrRegion || shopOrderDetails?.city || 'Halaba').slice(0, 120),
        dateOfBirth: typeof dateOfBirth === 'string' ? dateOfBirth.slice(0, 32) : '',
        gender: typeof gender === 'string' ? gender.slice(0, 32) : '',
        preferredLanguage: typeof preferredLanguage === 'string' ? preferredLanguage.slice(0, 16) : 'en',
        photoUrl: safePhotoUrl || '',
        shopOrderDetails,
        donationDetails,
        status: 'PENDING',
        isSandbox,
        verifyToken,
        createdAt: new Date().toISOString(),
        chapaData: chapaResponseData,
      };

      storePendingTransaction(txRef, transactionRecord);

      return res.json({
        success: true,
        checkout_url: checkoutUrl,
        tx_ref: txRef,
        verify_token: verifyToken,
        amount: String(numericAmount),
        tier: tier || 'STANDARD',
        type,
        isSandbox,
        message: 'Payment initialized successfully. Complete payment to verify transaction.',
      });
    } catch (error: any) {
      console.error('[Error in /api/initialize-payment]:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to initialize payment with Chapa',
      });
    }
  });


  /**
   * GET & POST /api/verify-payment/:tx_ref
   * Verifies the payment with Chapa.
   * Registration MUST NOT be successful unless payment is verified!
   */
  const handleVerify = async (txRef: string, req: Request, res: Response) => {
    if (!txRef) {
      return res.status(400).json({
        verified: false,
        error: 'Missing tx_ref parameter',
      });
    }

    const transaction = pendingTransactions.get(txRef);
    if (!transaction) {
      return res.status(404).json({
        verified: false,
        error: 'No transaction found for the supplied reference.',
      });
    }

    const providedToken =
      (typeof req.body?.verify_token === 'string' && req.body.verify_token) ||
      (typeof req.headers['x-verify-token'] === 'string' && req.headers['x-verify-token']) ||
      (typeof req.query.token === 'string' && req.query.token) ||
      '';
    const hasSessionToken = safeTokenMatch(providedToken, transaction.verifyToken);
    const hasAdminAuth = !hasSessionToken ? (await isAdminBearerRequest(req)).ok : false;
    const includeFullDetails = hasSessionToken || hasAdminAuth;

    const formatVerifiedPayload = (tx: PendingTransaction) => {
      const type = tx.type || 'MEMBERSHIP';
      const base = {
        verified: true,
        status: 'success',
        type,
        referenceNumber: tx.referenceNumber,
        amount: tx.amount,
        tier: tx.tier,
        verifiedAt: tx.verifiedAt,
      };
      if (!includeFullDetails) {
        return base;
      }
      return {
        ...base,
        order: type === 'SHOP_ORDER' ? {
          orderNumber: tx.referenceNumber,
          itemId: tx.shopOrderDetails?.itemId || 'item-unknown',
          itemName: tx.shopOrderDetails?.itemName || 'Halaba Jersey',
          size: tx.shopOrderDetails?.size || 'Standard',
          amount: Number(tx.amount),
          fullName: tx.fullName,
          email: tx.email,
          phone: tx.phone,
          streetAddress: tx.shopOrderDetails?.streetAddress || '',
          city: tx.shopOrderDetails?.city || tx.cityOrRegion,
          subcityOrRegion: tx.shopOrderDetails?.subcityOrRegion || '',
          status: 'PAID',
          tx_ref: tx.tx_ref,
          verifiedAt: tx.verifiedAt,
        } : undefined,
        donation: type === 'DONATION' ? {
          donationNumber: tx.referenceNumber,
          fullName: tx.fullName,
          email: tx.email,
          phone: tx.phone,
          amount: Number(tx.amount),
          purpose: tx.donationDetails?.purpose || 'General Club Support',
          status: 'COMPLETED',
          tx_ref: tx.tx_ref,
          verifiedAt: tx.verifiedAt,
        } : undefined,
        member: type === 'MEMBERSHIP' ? {
          fullName: tx.fullName,
          dateOfBirth: tx.dateOfBirth,
          gender: tx.gender,
          phone: tx.phone,
          email: tx.email,
          cityOrRegion: tx.cityOrRegion,
          membershipType: tx.tier,
          preferredLanguage: tx.preferredLanguage,
          photoUrl: tx.photoUrl,
          referenceNumber: tx.referenceNumber,
          amountPaid: tx.amount,
          tx_ref: tx.tx_ref,
          status: 'APPROVED',
        } : undefined,
      };
    };

    // If already verified
    if (transaction.status === 'SUCCESS' && transaction.referenceNumber) {
      return res.json(formatVerifiedPayload(transaction));
    }

    // If live transaction through Chapa API, query Chapa verification
    if (!transaction.isSandbox && isChapaConfigured) {
      try {
        const verifyRes = await fetch(`https://api.chapa.co/v1/transaction/verify/${encodeURIComponent(txRef)}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${CHAPA_SECRET_KEY}`,
          },
        });

        const verifyJson = await verifyRes.json();
        console.log(`[Chapa Verify ${txRef}]:`, verifyJson?.status);

        if (verifyRes.ok && verifyJson.status === 'success' && verifyJson.data?.status === 'success') {
          const randNum = crypto.randomInt(1000, 9999);
          const type = transaction.type || 'MEMBERSHIP';
          const refNumber = type === 'SHOP_ORDER'
            ? `HCFC-SHOP-${randNum}`
            : type === 'DONATION'
            ? `HCFC-DON-${randNum}`
            : `HCFC-2026-M${randNum}`;

          transaction.status = 'SUCCESS';
          transaction.referenceNumber = refNumber;
          transaction.verifiedAt = new Date().toISOString();
          transaction.chapaData = verifyJson.data;

          pendingTransactions.set(txRef, transaction);

          return res.json({
            ...formatVerifiedPayload(transaction),
            message: 'Chapa payment successfully verified.',
          });
        } else {
          return res.json({
            verified: false,
            status: verifyJson.data?.status || 'pending',
            message: 'Payment has not been completed or verified yet on Chapa.',
          });
        }
      } catch (err: any) {
        console.error('[Chapa Verify API Error]:', err);
        return res.status(502).json({
          verified: false,
          error: 'Error communicating with Chapa verification endpoint.',
        });
      }
    }

    // In sandbox or pending state:
    return res.json({
      verified: false,
      status: transaction.status.toLowerCase(),
      isSandbox: transaction.isSandbox,
      type: transaction.type || 'MEMBERSHIP',
      message: 'Payment has not been completed or verified yet. Please complete the payment first.',
    });
  };

  app.get('/api/verify-payment/:tx_ref', paymentRateLimit, async (req: Request, res: Response) => {
    const txRef = Array.isArray(req.params.tx_ref) ? req.params.tx_ref[0] : req.params.tx_ref;
    await handleVerify(txRef || '', req, res);
  });

  app.post('/api/verify-payment', paymentRateLimit, async (req: Request, res: Response) => {
    const txRef = typeof req.body?.tx_ref === 'string' ? req.body.tx_ref : '';
    await handleVerify(txRef, req, res);
  });

  /**
   * POST /api/complete-sandbox-payment
   * Simulates successful payment completion ONLY for sandbox/test sessions with matching verify_token
   */
  app.post('/api/complete-sandbox-payment', paymentRateLimit, (req: Request, res: Response) => {
    if (isChapaConfigured) {
      return res.status(403).json({
        success: false,
        error: 'Sandbox payment completion is disabled while live payment gateway is active.',
      });
    }

    const { tx_ref, method, verify_token } = req.body || {};
    if (typeof tx_ref !== 'string' || !tx_ref.trim()) {
      return res.status(400).json({ success: false, error: 'tx_ref is required' });
    }

    const transaction = pendingTransactions.get(tx_ref.trim());
    if (!transaction) {
      return res.status(404).json({ success: false, error: 'Transaction not found' });
    }

    if (!transaction.isSandbox) {
      return res.status(403).json({
        success: false,
        error: 'Sandbox completion is not permitted for live transactions.',
      });
    }

    if (!safeTokenMatch(verify_token, transaction.verifyToken)) {
      return res.status(403).json({
        success: false,
        error: 'Invalid or missing transaction verification token.',
      });
    }

    if (transaction.status === 'SUCCESS') {
      return res.status(409).json({
        success: false,
        error: 'Transaction has already been completed.',
      });
    }

    const randNum = crypto.randomInt(1000, 9999);
    const type = transaction.type || 'MEMBERSHIP';
    const refNumber = type === 'SHOP_ORDER'
      ? `HCFC-SHOP-${randNum}`
      : type === 'DONATION'
      ? `HCFC-DON-${randNum}`
      : `HCFC-2026-M${randNum}`;

    transaction.status = 'SUCCESS';
    transaction.referenceNumber = refNumber;
    transaction.paymentMethod = typeof method === 'string' && method.trim() ? method.trim() : 'Telebirr';
    transaction.verifiedAt = new Date().toISOString();

    pendingTransactions.set(transaction.tx_ref, transaction);

    console.log(`[Sandbox Paid] Completed ${type} payment for ${transaction.tx_ref}, refNumber=${refNumber}, amount=${transaction.amount}`);

    return res.json({
      success: true,
      verified: true,
      type,
      referenceNumber: refNumber,
      amount: transaction.amount,
      tier: transaction.tier,
      verifiedAt: transaction.verifiedAt,
      order: type === 'SHOP_ORDER' ? {
        orderNumber: refNumber,
        itemId: transaction.shopOrderDetails?.itemId || 'item-unknown',
        itemName: transaction.shopOrderDetails?.itemName || 'Halaba Jersey',
        size: transaction.shopOrderDetails?.size || 'Standard',
        amount: Number(transaction.amount),
        fullName: transaction.fullName,
        email: transaction.email,
        phone: transaction.phone,
        streetAddress: transaction.shopOrderDetails?.streetAddress || '',
        city: transaction.shopOrderDetails?.city || transaction.cityOrRegion,
        subcityOrRegion: transaction.shopOrderDetails?.subcityOrRegion || '',
        status: 'PAID',
        tx_ref: transaction.tx_ref,
        verifiedAt: transaction.verifiedAt,
      } : undefined,
      donation: type === 'DONATION' ? {
        donationNumber: refNumber,
        fullName: transaction.fullName,
        email: transaction.email,
        phone: transaction.phone,
        amount: Number(transaction.amount),
        purpose: transaction.donationDetails?.purpose || 'General Club Support',
        status: 'COMPLETED',
        tx_ref: transaction.tx_ref,
        verifiedAt: transaction.verifiedAt,
      } : undefined,
      member: type === 'MEMBERSHIP' ? {
        fullName: transaction.fullName,
        dateOfBirth: transaction.dateOfBirth,
        gender: transaction.gender,
        phone: transaction.phone,
        email: transaction.email,
        cityOrRegion: transaction.cityOrRegion,
        membershipType: transaction.tier,
        preferredLanguage: transaction.preferredLanguage,
        photoUrl: transaction.photoUrl,
        referenceNumber: refNumber,
        amountPaid: transaction.amount,
        tx_ref: transaction.tx_ref,
        status: 'APPROVED',
      } : undefined,
      message: 'Sandbox payment completed and verified.',
    });
  });

  /**
   * GET /api/payment-status/:tx_ref
   * Quick status check (non-PII summary only)
   */
  app.get('/api/payment-status/:tx_ref', (req: Request, res: Response) => {
    const txRef = Array.isArray(req.params.tx_ref) ? req.params.tx_ref[0] : req.params.tx_ref;
    const transaction = txRef ? pendingTransactions.get(txRef) : undefined;
    if (!transaction) {
      return res.status(404).json({ found: false });
    }
    return res.json({
      found: true,
      status: transaction.status,
      type: transaction.type || 'MEMBERSHIP',
      amount: transaction.amount,
      tier: transaction.tier,
      isSandbox: transaction.isSandbox,
      referenceNumber: transaction.referenceNumber,
    });
  });

  /**
   * GET /api/shop-orders
   * Retrieves all jersey & merchandise transactions (Admin Authenticated Only)
   */
  app.get('/api/shop-orders', requireExpressAdminAuth, (_req: Request, res: Response) => {
    const orders: any[] = [];
    pendingTransactions.forEach((tx) => {
      if (tx.type === 'SHOP_ORDER' || tx.shopOrderDetails) {
        orders.push({
          orderNumber: tx.referenceNumber || tx.tx_ref,
          itemId: tx.shopOrderDetails?.itemId || 'unknown',
          itemName: tx.shopOrderDetails?.itemName || 'Halaba FC Jersey',
          size: tx.shopOrderDetails?.size || 'Standard',
          amount: Number(tx.amount),
          fullName: tx.fullName,
          email: tx.email,
          phone: tx.phone,
          streetAddress: tx.shopOrderDetails?.streetAddress || '',
          city: tx.shopOrderDetails?.city || tx.cityOrRegion,
          subcityOrRegion: tx.shopOrderDetails?.subcityOrRegion || '',
          status: tx.status === 'SUCCESS' ? 'PAID' : 'PENDING',
          tx_ref: tx.tx_ref,
          createdAt: tx.createdAt,
          verifiedAt: tx.verifiedAt,
        });
      }
    });
    return res.json({ success: true, count: orders.length, orders });
  });

  /**
   * GET /api/donations
   * Retrieves all supporter donations (Admin Authenticated Only)
   */
  app.get('/api/donations', requireExpressAdminAuth, (_req: Request, res: Response) => {
    const donations: any[] = [];
    pendingTransactions.forEach((tx) => {
      if (tx.type === 'DONATION' || tx.donationDetails) {
        donations.push({
          donationNumber: tx.referenceNumber || tx.tx_ref,
          fullName: tx.fullName,
          email: tx.email,
          phone: tx.phone,
          amount: Number(tx.amount),
          purpose: tx.donationDetails?.purpose || 'General Club Support',
          status: tx.status === 'SUCCESS' ? 'COMPLETED' : 'PENDING',
          tx_ref: tx.tx_ref,
          createdAt: tx.createdAt,
          verifiedAt: tx.verifiedAt,
        });
      }
    });
    return res.json({ success: true, count: donations.length, donations });
  });

  /**
   * GET /api/club-badge
   * Same-origin allowlisted proxy for club crest images and server-side badge lookups.
   */
  const BADGE_FILE_REGEX = /^[A-Za-z0-9_-]{1,120}\.(?:png|jpe?g|webp)$/i;
  app.get('/api/club-badge', publicProxyRateLimit, async (req: Request, res: Response) => {
    const badgeFile = typeof req.query.b === 'string' ? req.query.b.trim() : '';
    const teamQuery = typeof req.query.team === 'string' ? req.query.team.trim() : '';
    const teamIdParam = typeof req.query.id === 'string' ? req.query.id.trim() : '';

    if (teamQuery || teamIdParam) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
      try {
        let apiUrl: string;
        if (/^\d{1,16}$/.test(teamIdParam)) {
          apiUrl = `https://www.thesportsdb.com/api/v1/json/123/lookupteam.php?id=${encodeURIComponent(teamIdParam)}`;
        } else if (teamQuery.length >= 2 && teamQuery.length <= 80) {
          apiUrl = `https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t=${encodeURIComponent(teamQuery)}`;
        } else {
          return res.status(400).json({ success: false, badgeUrl: null });
        }

        const upstream = await fetch(apiUrl);
        if (!upstream.ok) {
          return res.json({ success: true, badgeUrl: null });
        }
        const data = (await upstream.json()) as any;
        const teamObj = data?.teams?.[0];
        const rawBadge = teamObj?.strBadge || teamObj?.strTeamBadge || null;
        const proxiedBadge = toProxiedBadgeUrl(typeof rawBadge === 'string' ? rawBadge : null) || null;
        return res.json({ success: true, badgeUrl: proxiedBadge });
      } catch {
        return res.json({ success: true, badgeUrl: null });
      }
    }

    if (!BADGE_FILE_REGEX.test(badgeFile)) {
      return res.status(400).send('Invalid badge identifier');
    }

    try {
      let upstreamRes = await fetch(`https://r2.thesportsdb.com/images/media/team/badge/${badgeFile}`);
      if (upstreamRes.status === 404) {
        upstreamRes = await fetch(`https://www.thesportsdb.com/images/media/team/badge/${badgeFile}`);
      }
      if (!upstreamRes.ok) {
        return res.status(upstreamRes.status === 404 ? 404 : 502).send('Badge not found');
      }
      const contentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();
      if (!contentType.startsWith('image/')) {
        return res.status(502).send('Invalid upstream image type');
      }
      const buffer = Buffer.from(await upstreamRes.arrayBuffer());
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=2592000, stale-while-revalidate=604800');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.send(buffer);
    } catch {
      return res.status(502).send('Failed to load badge');
    }
  });

  // In-memory cache for dev standings from live league feed
  let cachedStandings: any[] | null = null;
  let cachedStandingsSeason = '2026-2027';
  let lastStandingsSyncTime = 0;

  /**
   * GET /api/standings/live (plus legacy alias /api/standings/sportsdb for older APKs)
   * Fetches official Ethiopian Premier League standings from the upstream league feed
   */
  const handleStandingsLive = async (req: Request, res: Response) => {
    try {
      const season = typeof req.query.season === 'string' && req.query.season.trim() ? req.query.season.trim() : '2026-2027';
      const strict = req.query.strict === '1' || req.query.strict === 'true';
      const bypassCache = req.query.refresh === '1';

      const now = Date.now();
      if (
        !bypassCache &&
        cachedStandings &&
        cachedStandings.length >= 18 &&
        cachedStandingsSeason === season &&
        now - lastStandingsSyncTime < 600000
      ) {
        const cachedHalaba = cachedStandings.find((t: any) => t.isHalaba || t.teamId === 'halaba');
        return res.json({
          success: true,
          liveFetched: true,
          source: 'Official League Feed (Cached)',
          league: 'Ethiopian Premier League',
          season,
          round: `Round ${cachedHalaba?.played || 7} Completed`,
          count: cachedStandings.length,
          standings: cachedStandings,
        });
      }

      console.log('[League Sync] Fetching official Ethiopian Premier League table...');
      const result = await fetchOfficialSportsDbStandings({
        season,
        requireLiveSuccess: strict,
      });

      if (!result.ok) {
        if (!bypassCache && cachedStandings && cachedStandings.length >= 18 && cachedStandingsSeason === season) {
          const cachedHalaba = cachedStandings.find((t: any) => t.isHalaba || t.teamId === 'halaba');
          return res.json({
            success: true,
            liveFetched: true,
            source: 'Official League Feed (Cached)',
            league: 'Ethiopian Premier League',
            season,
            round: `Round ${cachedHalaba?.played || 7} Completed`,
            count: cachedStandings.length,
            standings: cachedStandings,
          });
        }
        return res.status(502).json({
          success: false,
          liveFetched: false,
          error: result.error || 'Failed to sync official league standings',
        });
      }

      if (result.liveFetched && result.standings.length >= 18) {
        cachedStandings = result.standings;
        cachedStandingsSeason = season;
        lastStandingsSyncTime = Date.now();
      }

      const liveHalaba = result.standings.find((t) => t.isHalaba || t.teamId === 'halaba');

      return res.json({
        success: true,
        liveFetched: result.liveFetched,
        source: result.source,
        league: 'Ethiopian Premier League',
        season,
        round: `Round ${liveHalaba?.played || 7} Completed`,
        count: result.standings.length,
        standings: result.standings,
      });
    } catch (err: any) {
      console.warn('[Notice fetching live standings]:', err?.message || err);
      return res.status(500).json({
        success: false,
        liveFetched: false,
        error: 'Failed to sync official league standings',
      });
    }
  };
  app.get('/api/standings/live', publicProxyRateLimit, handleStandingsLive);
  app.get('/api/standings/sportsdb', publicProxyRateLimit, handleStandingsLive);

  // In-memory cache for Halaba City fixtures from live league feed
  let cachedHalabaFixtures: any[] | null = null;
  let lastFixturesSyncTime = 0;

  /**
   * GET /api/fixtures/live (plus legacy alias /api/fixtures/sportsdb for older APKs)
   * Fetches official Halaba City FC fixtures and results (Ethiopian Premier League, Season 2026-2027)
   * Strictly filters and delivers ONLY fixtures and results involving Halaba City FC.
   */
  const handleFixturesLive = async (_req: Request, res: Response) => {
    try {
      const now = Date.now();
      const hasLiveCached = Boolean(cachedHalabaFixtures?.some((m: any) => m.status === 'LIVE'));
      const cacheTtlMs = hasLiveCached ? 30000 : 180000;
      if (cachedHalabaFixtures && cachedHalabaFixtures.length > 0 && now - lastFixturesSyncTime < cacheTtlMs) {
        return res.json({
          success: true,
          source: 'Official League Feed (Cached)',
          season: '2026-2027',
          count: cachedHalabaFixtures.length,
          fixtures: cachedHalabaFixtures,
        });
      }

      const HALABA_UPSTREAM_ID = '157333';

      const parseSafeJson = async (response: globalThis.Response): Promise<any | null> => {
        if (!response.ok) return null;
        const text = await response.text();
        if (!text || text.trim().startsWith('<')) return null;
        try {
          return JSON.parse(text);
        } catch {
          return null;
        }
      };

      const utcTimeToEat = (strTime?: string, fallback = '15:00'): string => {
        if (!strTime || typeof strTime !== 'string') return fallback;
        const match = strTime.trim().match(/^(\d{2}):(\d{2})/);
        if (!match) return fallback;
        const utcH = Number.parseInt(match[1], 10);
        const m = match[2];
        if (!Number.isFinite(utcH)) return fallback;
        const eatH = (utcH + 3) % 24;
        return `${String(eatH).padStart(2, '0')}:${m}`;
      };

      const normalizeTeam = (name: string, id?: string) => {
        const s = (name || '').toLowerCase();
        const idStr = String(id || '');
        if (s.includes('halaba')) return { id: 'halaba', name: 'Halaba Ketema (በርበሬዎቹ)', isHalaba: true };
        if (s.includes('cbe') || s.includes('nigd')) return { id: 'cbe_sa', name: 'Ethiopia Nigd Bank (CBE SA)', isHalaba: false };
        if (s.includes('medhin') || s.includes('insurance')) return { id: 'insurance', name: 'Ethiopian Medhin (Insurance)', isHalaba: false };
        if (s.includes('adama')) return { id: 'adama', name: 'Adama Kenema SC', isHalaba: false };
        if (s.includes('electric')) return { id: 'electric', name: 'Ethio Electric', isHalaba: false };
        if (s.includes('bahir')) return { id: 'bahirdar', name: 'Bahir Dar Kenema', isHalaba: false };
        if (s.includes('fasil')) return { id: 'fasil', name: 'Fasil Kenema', isHalaba: false };
        if (s.includes('bunna') && !s.includes('sidama')) return { id: 'bunna', name: 'Ethiopian Coffee SC', isHalaba: false };
        if (s.includes('coffee') && !s.includes('sidama')) return { id: 'bunna', name: 'Ethiopian Coffee SC', isHalaba: false };
        if (s.includes('george') || s.includes('giorgis')) return { id: 'saintgeorge', name: 'Saint George SC', isHalaba: false };
        if (s.includes('defence') || s.includes('mekelakeya') || s.includes('mechal')) return { id: 'defence', name: 'Mechal (Defence Force)', isHalaba: false };
        if (s.includes('welwalo')) return { id: 'welwalo', name: 'Welwalo Adigrat University', isHalaba: false };
        if (s.includes('dicha') || s.includes('wolaitta')) return { id: 'wolaitta', name: 'Wolaitta Dicha', isHalaba: false };
        if (s.includes('hosaena') || s.includes('hossana') || s.includes('hadiya')) return { id: 'hosaena', name: 'Hadiya Hosaena', isHalaba: false };
        if (s.includes('chencha') || s.includes('gamo')) return { id: 'gamochencha', name: 'Gamo Chencha', isHalaba: false };
        if (s.includes('sidama')) return { id: 'sidama', name: 'Sidama Coffee SC', isHalaba: false };
        if (s.includes('hawassa')) return { id: 'hawassa', name: 'Hawassa Kenema SC', isHalaba: false };
        if (s.includes('shaggar') || s.includes('sheger')) return { id: 'shaggar', name: 'Shaggar City FC', isHalaba: false };
        if (s.includes('negelle') || s.includes('negele')) return { id: 'negelle', name: 'Negelle Arsi FC', isHalaba: false };

        switch (idStr) {
          case '157333': return { id: 'halaba', name: 'Halaba Ketema (በርበሬዎቹ)', isHalaba: true };
          case '149377': return { id: 'cbe_sa', name: 'Ethiopia Nigd Bank (CBE SA)', isHalaba: false };
          case '146921': return { id: 'insurance', name: 'Ethiopian Medhin (Insurance)', isHalaba: false };
          case '141024': return { id: 'adama', name: 'Adama Kenema SC', isHalaba: false };
          case '146920': return { id: 'electric', name: 'Ethio Electric', isHalaba: false };
          case '141026': return { id: 'bahirdar', name: 'Bahir Dar Kenema', isHalaba: false };
          case '141029': return { id: 'fasil', name: 'Fasil Kenema', isHalaba: false };
          case '141028': return { id: 'bunna', name: 'Ethiopian Coffee SC', isHalaba: false };
          case '141030': return { id: 'saintgeorge', name: 'Saint George SC', isHalaba: false };
          case '143767': return { id: 'defence', name: 'Mechal (Defence Force)', isHalaba: false };
          case '149378': return { id: 'welwalo', name: 'Welwalo Adigrat University', isHalaba: false };
          case '141032': return { id: 'wolaitta', name: 'Wolaitta Dicha', isHalaba: false };
          case '141033': return { id: 'hosaena', name: 'Hadiya Hosaena', isHalaba: false };
          case '157334': return { id: 'gamochencha', name: 'Gamo Chencha', isHalaba: false };
          case '141031': return { id: 'sidama', name: 'Sidama Coffee SC', isHalaba: false };
          case '141025': return { id: 'hawassa', name: 'Hawassa Kenema SC', isHalaba: false };
          case '153586': return { id: 'shaggar', name: 'Shaggar City FC', isHalaba: false };
          case '153585': return { id: 'negelle', name: 'Negelle Arsi FC', isHalaba: false };
          default: return { id: idStr || s.replace(/[^a-z0-9]/g, ''), name: name || 'Team', isHalaba: false };
        }
      };

      // Baseline verified 2026/27 Halaba City FC EPL campaign matches
      const baselineHalabaMatches: any[] = [
        {
          id: 'm-epl-rd1',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2026-10-09',
          kickoffTime: '15:00',
          venue: 'Halaba Stadium, Halaba Kulito',
          homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          awayTeam: { id: 'welwalo', name: 'Welwalo Adigrat University', isHalaba: false },
          status: 'FINISHED',
          score: { home: 1, away: 1 },
          halftimeScore: { home: 1, away: 0 },
          round: 'Round 1',
          summary: 'Round 1 opener: Halaba Ketema earned their first Ethiopian Premier League point in a hard-fought 1-1 draw with Welwalo Adigrat University at Halaba Stadium.',
        },
        {
          id: 'm-epl-rd2',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2026-10-16',
          kickoffTime: '15:00',
          venue: 'Halaba Stadium, Halaba Kulito',
          homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          awayTeam: { id: 'bahirdar', name: 'Bahir Dar Kenema', isHalaba: false },
          status: 'FINISHED',
          score: { home: 1, away: 0 },
          halftimeScore: { home: 0, away: 0 },
          round: 'Round 2',
          summary: 'Historic Round 2 triumph: Halaba Ketema defeated Bahir Dar Kenema 1-0 at Halaba Stadium to capture their first ever victory in the Ethiopian Premier League.',
        },
        {
          id: 'm-epl-rd3',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2026-10-20',
          kickoffTime: '15:00',
          venue: 'Halaba Stadium, Halaba Kulito',
          homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          awayTeam: { id: 'fasil', name: 'Fasil Kenema', isHalaba: false },
          status: 'FINISHED',
          score: { home: 1, away: 1 },
          halftimeScore: { home: 1, away: 0 },
          round: 'Round 3',
          summary: 'Round 3: Halaba Ketema maintained their undefeated home record at Halaba Stadium in an electric 1-1 thriller against Fasil Kenema.',
        },
        {
          id: 'm-epl-rd4',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2026-10-26',
          kickoffTime: '15:00',
          venue: 'Adama Science and Technology University Stadium',
          homeTeam: { id: 'wolaitta', name: 'Wolaitta Dicha', isHalaba: false },
          awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          status: 'FINISHED',
          score: { home: 6, away: 0 },
          round: 'Round 4',
          summary: 'Round 4 away trip against Wolaitta Dicha.',
        },
        {
          id: 'm-epl-rd5',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2026-10-30',
          kickoffTime: '15:00',
          venue: 'Halaba Stadium, Halaba Kulito',
          homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          awayTeam: { id: 'hosaena', name: 'Hadiya Hosaena', isHalaba: false },
          status: 'FINISHED',
          score: { home: 2, away: 1 },
          round: 'Round 5',
          summary: 'Round 5 victory: The Berberewochu secured a 2-1 win over Hadiya Hosaena at Halaba Stadium.',
        },
        {
          id: 'm-epl-rd6',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2026-11-22',
          kickoffTime: '15:30',
          venue: 'Addis Ababa Stadium',
          homeTeam: { id: 'electric', name: 'Ethio Electric', isHalaba: false },
          awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          status: 'FINISHED',
          score: { home: 1, away: 0 },
          round: 'Round 6',
          summary: 'Ethio Electric 1 - 0 Halaba Ketema (November 22, 2026). Tightly contested Round 6 clash at Addis Ababa Stadium.',
        },
        {
          id: 'm-epl-rd7',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2026-11-27',
          kickoffTime: '15:30',
          venue: 'Addis Ababa Stadium',
          homeTeam: { id: 'bunna', name: 'Ethiopian Coffee SC', isHalaba: false },
          awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          status: 'FINISHED',
          score: { home: 1, away: 1 },
          scorers: [
            { player: 'Taiba Mbonyumwami', minute: 49, team: 'home' },
            { player: 'Shimekt Gugsa', minute: 55, team: 'away' },
          ],
          round: 'Round 7',
          summary: 'Ethiopian Coffee SC 1 - 1 Halaba Ketema (November 27, 2026). Shimekt Gugsa converted a 55th-minute penalty to earn a valuable point at Addis Ababa Stadium.',
        },
        {
          id: 'm-epl-rd8',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2026-12-06',
          kickoffTime: '15:30',
          venue: 'Addis Ababa Stadium',
          homeTeam: { id: 'saintgeorge', name: 'Saint George SC', isHalaba: false },
          awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          status: 'UPCOMING',
          round: 'Round 8',
        },
        {
          id: 'm-epl-rd9',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2026-12-12',
          kickoffTime: '15:00',
          venue: 'Halaba Stadium, Halaba Kulito',
          homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          awayTeam: { id: 'cbe_sa', name: 'Ethiopia Nigd Bank (CBE SA)', isHalaba: false },
          status: 'UPCOMING',
          round: 'Round 9',
        },
        {
          id: 'm-epl-rd10',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2026-12-19',
          kickoffTime: '15:00',
          venue: 'Addis Ababa Stadium',
          homeTeam: { id: 'insurance', name: 'Ethiopian Medhin (Insurance)', isHalaba: false },
          awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          status: 'UPCOMING',
          round: 'Round 10',
        },
        {
          id: 'm-epl-rd11',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2026-12-26',
          kickoffTime: '15:00',
          venue: 'Halaba Stadium, Halaba Kulito',
          homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          awayTeam: { id: 'adama', name: 'Adama Kenema SC', isHalaba: false },
          status: 'UPCOMING',
          round: 'Round 11',
        },
        {
          id: 'm-epl-rd12',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2027-01-02',
          kickoffTime: '15:00',
          venue: 'Hawassa University Stadium',
          homeTeam: { id: 'sidama', name: 'Sidama Coffee SC', isHalaba: false },
          awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          status: 'UPCOMING',
          round: 'Round 12',
        },
        {
          id: 'm-epl-rd13',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2027-01-09',
          kickoffTime: '15:00',
          venue: 'Halaba Stadium, Halaba Kulito',
          homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          awayTeam: { id: 'hawassa', name: 'Hawassa Kenema SC', isHalaba: false },
          status: 'UPCOMING',
          round: 'Round 13',
        },
        {
          id: 'm-epl-rd14',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2027-01-16',
          kickoffTime: '15:00',
          venue: 'Addis Ababa Stadium',
          homeTeam: { id: 'defence', name: 'Mechal (Defence Force)', isHalaba: false },
          awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          status: 'UPCOMING',
          round: 'Round 14',
        },
        {
          id: 'm-epl-rd15',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2027-01-23',
          kickoffTime: '15:00',
          venue: 'Halaba Stadium, Halaba Kulito',
          homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          awayTeam: { id: 'shaggar', name: 'Shaggar City FC', isHalaba: false },
          status: 'UPCOMING',
          round: 'Round 15',
        },
        {
          id: 'm-epl-rd16',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2027-01-30',
          kickoffTime: '15:00',
          venue: 'Hawassa University Stadium',
          homeTeam: { id: 'negelle', name: 'Negelle Arsi FC', isHalaba: false },
          awayTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          status: 'UPCOMING',
          round: 'Round 16',
        },
        {
          id: 'm-epl-rd17',
          competition: 'ETHIOPIAN_PREMIER_LEAGUE',
          competitionName: 'Ethiopian Premier League',
          date: '2027-02-06',
          kickoffTime: '15:00',
          venue: 'Halaba Stadium, Halaba Kulito',
          homeTeam: { id: 'halaba', name: 'Halaba Ketema', isHalaba: true },
          awayTeam: { id: 'gamochencha', name: 'Gamo Chencha', isHalaba: false },
          status: 'UPCOMING',
          round: 'Round 17',
        },
      ];

      const fixturesMap = new Map<string, any>();
      baselineHalabaMatches.forEach((m) => fixturesMap.set(m.id, { ...m }));

      // Fetch live data safely from upstream feed on the server without triggering rate limits
      let liveFixturesFetched = false;
      try {
        const [nextRes, lastRes] = await Promise.allSettled([
          fetch('https://www.thesportsdb.com/api/v1/json/123/eventsnext.php?id=' + HALABA_UPSTREAM_ID).then(parseSafeJson),
          fetch('https://www.thesportsdb.com/api/v1/json/123/eventslast.php?id=' + HALABA_UPSTREAM_ID).then(parseSafeJson),
        ]);

        const rawEvents: any[] = [];
        const hasNextEvents =
          nextRes.status === 'fulfilled' && Array.isArray(nextRes.value?.events) && nextRes.value.events.length > 0;
        if (hasNextEvents) {
          rawEvents.push(...nextRes.value.events);
        }
        if (lastRes.status === 'fulfilled' && Array.isArray(lastRes.value?.results)) {
          rawEvents.push(...lastRes.value.results);
        }

        if (!hasNextEvents) {
          const round8Res = await fetch(
            'https://www.thesportsdb.com/api/v1/json/123/eventsround.php?id=4959&r=8&s=2026-2027'
          ).then(parseSafeJson);
          if (Array.isArray(round8Res?.events)) {
            rawEvents.push(...round8Res.events);
          }
        }

        const uniqueEventsMap = new Map<string, any>();
        for (const ev of rawEvents) {
          if (ev?.idEvent) {
            uniqueEventsMap.set(String(ev.idEvent), ev);
          }
        }

        // Filter strictly for Halaba City FC matches
        const halabaEvents = Array.from(uniqueEventsMap.values()).filter((e) => {
          const homeId = String(e.idHomeTeam || '');
          const awayId = String(e.idAwayTeam || '');
          const homeName = String(e.strHomeTeam || '').toLowerCase();
          const awayName = String(e.strAwayTeam || '').toLowerCase();
          const evName = String(e.strEvent || '').toLowerCase();
          return (
            homeId === HALABA_UPSTREAM_ID ||
            awayId === HALABA_UPSTREAM_ID ||
            homeName.includes('halaba') ||
            awayName.includes('halaba') ||
            evName.includes('halaba')
          );
        });

        if (halabaEvents.length > 0) {
          liveFixturesFetched = true;
        }

        // Merge live data into Halaba fixtures
        halabaEvents.forEach((e) => {
          const roundNum = e.intRound ? parseInt(e.intRound, 10) : null;
          const matchKey = roundNum ? `m-epl-rd${roundNum}` : `m-ev-${e.idEvent}`;
          const existing = fixturesMap.get(matchKey) || {};

          const homeTeam = normalizeTeam(e.strHomeTeam, e.idHomeTeam);
          const awayTeam = normalizeTeam(e.strAwayTeam, e.idAwayTeam);

          const parsedState = parseSportsDbMatchStatus(e, now);
          const authoritativeVenue = resolveAuthoritativeEplVenue(homeTeam.id, e.strVenue, existing.venue);

          fixturesMap.set(matchKey, {
            ...existing,
            id: matchKey,
            competition: 'ETHIOPIAN_PREMIER_LEAGUE',
            competitionName: e.strLeague || 'Ethiopian Premier League',
            date: e.dateEvent || existing.date,
            kickoffTime: utcTimeToEat(e.strTime, existing.kickoffTime || '15:00'),
            venue: authoritativeVenue,
            homeTeam: {
              ...homeTeam,
              logo: e.strHomeTeamBadge
                ? toProxiedBadgeUrl(String(e.strHomeTeamBadge))
                : toProxiedBadgeUrl(existing.homeTeam?.logo),
            },
            awayTeam: {
              ...awayTeam,
              logo: e.strAwayTeamBadge
                ? toProxiedBadgeUrl(String(e.strAwayTeamBadge))
                : toProxiedBadgeUrl(existing.awayTeam?.logo),
            },
            status: parsedState.status,
            score: parsedState.score,
            liveMinute: parsedState.liveMinute,
            livePeriod: parsedState.livePeriod,
            round: e.intRound ? `Round ${e.intRound}` : existing.round,
            summary: existing.summary || `${homeTeam.name} vs ${awayTeam.name} in Ethiopian Premier League ${e.intRound ? `Round ${e.intRound}` : ''}`,
          });
        });
      } catch (err: any) {
        console.warn('[League Fixtures Fetch Notice]:', err?.message || err);
      }

      // Preserve previously cached live fixtures if upstream returned empty/rate-limited
      if (!liveFixturesFetched && cachedHalabaFixtures && cachedHalabaFixtures.length > 0) {
        return res.json({
          success: true,
          liveFetched: false,
          source: 'Official League Feed (Cached)',
          season: '2026-2027',
          league: 'Ethiopian Premier League',
          count: cachedHalabaFixtures.length,
          fixtures: cachedHalabaFixtures,
        });
      }

      // Convert map to array and strictly filter for Halaba matches only
      const allHalabaFixtures = Array.from(fixturesMap.values()).filter(
        (m: any) =>
          m.homeTeam?.isHalaba ||
          m.awayTeam?.isHalaba ||
          m.homeTeam?.id === 'halaba' ||
          m.awayTeam?.id === 'halaba' ||
          m.homeTeam?.name?.toLowerCase().includes('halaba') ||
          m.awayTeam?.name?.toLowerCase().includes('halaba')
      );

      // Sort by date chronologically
      allHalabaFixtures.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

      // Update in-memory cache only when live data succeeded or cache was empty
      if (liveFixturesFetched || !cachedHalabaFixtures || cachedHalabaFixtures.length === 0) {
        cachedHalabaFixtures = allHalabaFixtures;
        lastFixturesSyncTime = Date.now();
      }

      return res.json({
        success: true,
        liveFetched: liveFixturesFetched,
        source: liveFixturesFetched ? 'Official League Live Feed' : 'Official League Baseline',
        season: '2026-2027',
        league: 'Ethiopian Premier League',
        count: allHalabaFixtures.length,
        fixtures: allHalabaFixtures,
      });
    } catch (err: any) {
      console.warn('[Error in /api/fixtures/live]:', err?.message || err);
      return res.status(500).json({
        success: false,
        error: 'Failed to sync Halaba fixtures from live feed',
      });
    }
  };
  app.get('/api/fixtures/live', publicProxyRateLimit, handleFixturesLive);
  app.get('/api/fixtures/sportsdb', publicProxyRateLimit, handleFixturesLive);

  // Dynamic Sitemap.xml in Node/Express
  app.get('/sitemap.xml', async (_req: Request, res: Response) => {
    try {
      const xml = await generateDynamicSitemapXml(null);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=1800');
      res.status(200).send(xml);
    } catch {
      res.status(500).send('');
    }
  });

  // Vite Integration
  const isProduction = process.env.NODE_ENV === 'production';
  if (isProduction && !process.env.VITE_DEV) {
    app.use(express.static(path.join(__dirname, 'dist'), { index: false }));
    app.get('*', async (req: Request, res: Response) => {
      try {
        const htmlPath = path.join(__dirname, 'dist', 'index.html');
        const rawHtml = fs.readFileSync(htmlPath, 'utf8');
        const { route, isKnownPublicRoute, isAdminRoute } = resolveEdgeRoute(req.path);
        const snapshot = await loadEdgeClubSnapshot(null, { includeProducts: route === 'shop' });
        const seo = buildEdgeSeoOutput(route, isKnownPublicRoute, isAdminRoute, snapshot);
        if (isAdminRoute || !isKnownPublicRoute) {
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.status(200).send(applySeoToHtmlString(rawHtml, seo));
      } catch {
        res.sendFile(path.join(__dirname, 'dist', 'index.html'));
      }
    });
  } else {
    // Disable HMR in middleware mode to avoid conflicting WebSocket servers and crashes in dev environment
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        host: HOST,
        port: PORT,
        hmr: false,
      },
      appType: 'spa',
    });
    // Wait until Vite's background optimizeDeps finishes committing _metadata.json before accepting requests
    const viteMetaPath = path.join(__dirname, 'node_modules', '.vite', 'deps', '_metadata.json');
    await vite.transformRequest('/node_modules/.vite/deps/react.js').catch(() => {});
    for (let attempt = 0; attempt < 40 && !fs.existsSync(viteMetaPath); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    vite.moduleGraph.invalidateAll();
    await vite.warmupRequest('/src/main.tsx');
    app.use(vite.middlewares);
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`⚽ Halaba City FC Server listening on http://${HOST}:${PORT}`);
  });

  server.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE') {
      console.warn(`[Server Notice] Port ${PORT} already in use. Retrying or keeping running...`);
    } else {
      console.error('[Server Listen Error]:', err);
    }
  });
}

startServer().catch((err) => {
  console.error('[Failed to start server]:', err);
});
