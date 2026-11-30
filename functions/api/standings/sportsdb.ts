/**
 * Backwards-compatible alias for legacy clients/APKs calling /api/standings/sportsdb.
 * Current web/mobile clients call /api/standings/live directly.
 */
export { onRequestGet, onRequest } from './live';
