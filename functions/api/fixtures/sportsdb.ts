/**
 * Backwards-compatible alias for legacy clients/APKs calling /api/fixtures/sportsdb.
 * Current web/mobile clients call /api/fixtures/live directly.
 */
export { onRequestGet, onRequest } from './live';
