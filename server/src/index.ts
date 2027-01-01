import 'dotenv/config';
// Patches Express 4 so a rejected promise from an async route handler is
// forwarded to the error-handling middleware instead of becoming an unhandled
// rejection that crashes the process (a DoS vector). Must be imported before
// any routes are registered.
import 'express-async-errors';
import './config.js'; // validates env vars at startup
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { db } from './db.js';
import { config } from './config.js';
import { migrate } from './migrate.js';
import { systemsRouter } from './routes/systems.js';
import { jumpPlansRouter } from './routes/jumpPlans.js';
import { routePlansRouter } from './routes/routePlans.js';
import { structuresRouter } from './routes/structures.js';
import { sdeRouter } from './routes/sde.js';
import { regionsRouter } from './routes/regions.js';
import { authRouter } from './routes/auth.js';
import { mapsRouter } from './routes/maps.js';
import { characterRouter } from './routes/character.js';
import killboardRouter from './routes/killboard.js';
import activityRouter, { initActivity } from './routes/activity.js';
import statsRouter      from './routes/stats.js';
import incursionsRouter  from './routes/incursions.js';
import insurgencyRouter  from './routes/insurgency.js';
import stormsRouter       from './routes/storms.js';
import scoutRouter        from './routes/scout.js';
import routeRouter        from './routes/route.js';
import { flagPresetsRouter } from './routes/flagPresets.js';
import { backgroundsRouter } from './routes/backgrounds.js';
import wormholesRouter    from './routes/wormholes.js';
import releasesRouter     from './routes/releases.js';
import { loadRouteGraph } from './services/routeGraph.js';
import { startBlueLootRefresher } from './services/blueLoot.js';
import { seedDiscordWebhooksFromEnv } from './services/discordSeed.js';
import { seedAccessGrantsFromEnv } from './services/accessGrantsSeed.js';
import { applyOpenLoginRole } from './services/openRoles.js';
import { expireIdleOrgMaps, expireOrphanPersonalMaps } from './services/mapCleanup.js';
import { startSdeAutoUpdate } from './services/sdeUpdate.js';
import { startLocationPoller } from './services/locationPoll.js';
import { startWhSweeper } from './services/whSweep.js';
import { startMapReplay } from './services/mapReplay.js';
import { startConnLifetimeSweeper } from './services/connLifetimeSweep.js';
import { adsRouter } from './routes/ads.js';
import { startIskDonationPoller } from './services/iskDonations.js';
import { startKillFeed } from './services/killFeed.js';
import { startAccessRevalidation } from './services/accessRevalidate.js';
import { startTelemetry } from './services/telemetry.js';
import { telemetryRouter } from './routes/telemetry.js';
import { usageRouter, warmUsageReport } from './routes/usage.js';
import { gaConfigured } from './services/gaReport.js';
import { adminRouter, adminReadRouter, reportsRouter } from './routes/admin.js';
import { standingsRouter } from './routes/standings.js';
import { keysRouter } from './routes/keys.js';
import { apiV1Router } from './routes/apiV1.js';
import { shareRouter } from './routes/share.js';
import searchRouter from './routes/search.js';
import { dscanRouter } from './routes/dscan.js';
import { pilotsRouter } from './routes/pilots.js';
import { startDscanSweeper } from './services/dscan.js';
import { startSightingSweeper } from './services/pilotSightings.js';
import { startMapAuditPruner } from './services/mapAudit.js';
import { startPvpHistory } from './services/pvpHistory.js';
import { startKillStore } from './services/killStore.js';
import { authLimiter, esiLimiter, publicLimiter, appLimiter, apiKeyLimiter } from './middleware/rateLimits.js';
import { originGuard } from './middleware/originGuard.js';
import { slowRequests } from './middleware/slowRequests.js';
import { startFreezeDetector } from './services/freezeDetector.js';
import { startHangWatchdog } from './services/hangWatchdog.js';
import { createLogger } from './utils/logger.js';

const rootLog = createLogger('http');

const PgStore = connectPgSimple(session);
const app = express();
const PORT = process.env.PORT ?? 3001;

// Number of proxies in front of us — see config.trustProxy. Express uses this
// to pick the client's address out of X-Forwarded-For, which is what every
// IP-keyed rate limit is bucketed on.
app.set('trust proxy', config.trustProxy);
app.disable('x-powered-by');
// First, so the time counted includes everything after it (sessions included).
app.use(slowRequests);

// Default Helmet is safe for a JSON API: HSTS (HTTPS only), nosniff,
// frameguard=deny, referrer-policy=no-referrer, etc. This server only ever
// returns JSON (the SPA is served by nginx/traefik, which owns the frontend
// CSP), so we lock the API's own CSP all the way down: default-src 'none'
// forbids loading/executing anything should a response ever be interpreted as
// a document. Costs nothing on JSON responses.
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
  },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

app.use(cors({
  origin: process.env.FRONTEND_URL ?? 'http://localhost:5174',
  credentials: true,
}));
// inflate: false refuses compressed request bodies (415). Nothing we serve
// sends them, and body-parser < 1.20.9 can be stalled by trailing bytes after
// a compressed body (GHSA, Dependabot #58) -- this closes that path outright.
const jsonBody = express.json({ limit: '2mb', inflate: false });
// Merge-file (a file merged into a map) reads its own body the same way.
const MERGE_FILE_PATH = /^\/api\/maps\/[0-9a-f-]{36}\/merge-file$/i;
// Map import (and merge-file) reads its own body, with a larger cap, once the router has
// checked the session (routes/maps.ts) -- so a big upload is never parsed for
// someone who isn't signed in.
app.use((req, res, next) => {
  if (req.method === 'POST' && (req.path === '/api/maps/import' || MERGE_FILE_PATH.test(req.path))) { next(); return; }
  jsonBody(req, res, next);
});

// Derive cookie.secure from FRONTEND_URL's protocol rather than NODE_ENV.
// Tying it to NODE_ENV breaks the common "production build running over plain
// HTTP on localhost or a LAN box" case — the browser silently drops Secure
// cookies served over HTTP and OAuth state checks fail with a 400.
const frontendIsHttps = (process.env.FRONTEND_URL ?? '').startsWith('https://');

app.use(session({
  store: new PgStore({ pool: db, tableName: 'sessions', createTableIfMissing: true }),
  secret: config.sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: frontendIsHttps,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  },
}));

// Defense-in-depth CSRF gate on state-changing methods. Sits after the
// session middleware (so logout etc. still see the session) but before
// any route is reached. SameSite=lax is the primary protection; this
// catches the residual cases.
// The telemetry collector receives anonymous server-to-server pings (no browser
// Origin, no credentials), so it must be exempt from the CSRF origin check.
app.use(originGuard(process.env.FRONTEND_URL ?? 'http://localhost:5174', { exemptPaths: ['/api/telemetry'] }));

// Tight limiter ONLY on the SSO brute-force surface (login spam, state
// guessing). The rest of /auth — /me, /preferences, /settings,
// /switch-character, /logout — is normal authenticated traffic (fires on every
// load, character switch, map-option toggle and column-resize drag), so it gets
// the higher app ceiling. Putting the tight 20/min cap on all of /auth made a
// busy session (or rapid character switching) trip "too many requests".
app.use(['/auth/login', '/auth/callback', '/auth/add-character'], authLimiter);
app.use('/auth', appLimiter, authRouter);
app.use('/api/systems', publicLimiter, systemsRouter);
app.use('/api/sde', publicLimiter, sdeRouter);
app.use('/api/telemetry', publicLimiter, telemetryRouter);
app.use('/api/usage', publicLimiter, usageRouter);
app.use('/api/regions', appLimiter, regionsRouter);
app.use('/api/maps', appLimiter, mapsRouter);
app.use('/api/jump-plans', appLimiter, jumpPlansRouter);
app.use('/api/route-plans', appLimiter, routePlansRouter);
app.use('/api/structures', appLimiter, structuresRouter);
// Public read-only share endpoint — no auth, validates the share_token
// itself. Rate-limited under publicLimiter alongside other unauthed routes.
app.use('/api/share', publicLimiter, shareRouter);
app.use('/api/character', esiLimiter, characterRouter);
app.use('/api/killboard', esiLimiter, killboardRouter);
app.use('/api/activity',  esiLimiter, activityRouter);
app.use('/api/stats',      appLimiter, statsRouter);
app.use('/api/releases',   appLimiter, releasesRouter);
app.use('/api/incursions',  esiLimiter, incursionsRouter);
app.use('/api/insurgency',  esiLimiter, insurgencyRouter);
app.use('/api/storms',      esiLimiter, stormsRouter);
app.use('/api/scout',       esiLimiter, scoutRouter);
app.use('/api/route',       esiLimiter, routeRouter);
app.use('/api/flag-presets', appLimiter, flagPresetsRouter);
app.use('/api/ads',          appLimiter, adsRouter);
app.use('/api/backgrounds', appLimiter, backgroundsRouter);
app.use('/api/wormholes',   esiLimiter, wormholesRouter);
app.use('/api/admin/reports',     appLimiter, reportsRouter);
app.use('/api/admin',             appLimiter, adminReadRouter);
app.use('/api/admin',             appLimiter, adminRouter);
app.use('/api/standings',         appLimiter, standingsRouter);
app.use('/api/keys',              appLimiter, keysRouter);
// External read API (Bearer key or session). The app limiter per user/IP,
// plus a per-key one (rateLimits.ts apiKeyLimiter).
// DISABLE_EXTERNAL_API turns the whole surface off (403) without revoking keys.
app.use('/api/v1', (req, res, next) => {
  if (config.externalApiDisabled) return res.status(403).json({ error: 'External API is disabled' });
  next();
}, appLimiter, apiKeyLimiter, apiV1Router);
app.use('/api/search',            esiLimiter, searchRouter);
// D-scan analyser. Public: creating and viewing a scan needs no login (the
// app limiter keys anonymous callers by IP; creation has its own tighter cap).
app.use('/api/dscan',             appLimiter, dscanRouter);
app.use('/api/pilots',            appLimiter, pilotsRouter);

app.get('/health', (_req, res) => res.json({ ok: true }));

// Round-trip probe for the toolbar's Nexum latency. Empty and never cached, so
// the time measured is the network plus Express, nothing else.
app.get('/api/ping', publicLimiter, (_req, res) => {
  res.set('Cache-Control', 'no-store').status(204).end();
});

// Catch-all error middleware. Logs the failure with method+path for triage
// and returns a generic 500 — stack traces stay in the server logs rather
// than leaking through to a stray client. The 4-arg signature is what
// makes Express recognise this as an error handler vs a normal middleware.
//
// SyntaxError from express.json() (malformed body) shows up here too; we
// surface that as a clean 400 so the client knows it sent garbage.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: Error & { status?: number; type?: string }, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Invalid JSON body' });
    return;
  }
  // A compressed body, refused by inflate: false above. Expected noise, not
  // a server fault, so it is answered without logging.
  if (err.type === 'encoding.unsupported') {
    res.status(415).json({ error: 'Compressed request bodies are not supported' });
    return;
  }
  rootLog.error(`${req.method} ${req.originalUrl} →`, err);
  if (res.headersSent) return;
  res.status(err.status ?? 500).json({ error: 'internal' });
});

// Map-lifecycle cleanup: idle corp/alliance maps + personal maps whose owner can
// no longer log in. Both no-op in solo mode. See services/mapCleanup.ts.
async function cleanupMaps() {
  await expireIdleOrgMaps().catch((err) => rootLog.warn('expireIdleOrgMaps failed:', err));
  await expireOrphanPersonalMaps().catch((err) => rootLog.warn('expireOrphanPersonalMaps failed:', err));
}

migrate()
  .then(async () => {
    await seedDiscordWebhooksFromEnv();
    await seedAccessGrantsFromEnv();
    await applyOpenLoginRole().catch((err) => rootLog.warn('applyOpenLoginRole failed:', err));
    if (!config.restrictedMode && config.openLoginRole === 'admin') {
      rootLog.warn('Open install (no CORP_ID / ALLIANCE_ID): every login is an admin. A public install should set OPEN_LOGIN_ROLE=full and ADMIN_CHAR_ID.');
    }
    await cleanupMaps();
    setInterval(cleanupMaps, 60 * 60 * 1000); // re-check hourly
    await initActivity();
    await loadRouteGraph();
    const server = app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
    // Keep idle connections open longer than the proxy in front reuses them
    // (Traefik/nginx/Cloudflare). Node's 5s default could close a connection
    // just as the proxy sends the next request on it, and that request is lost
    // (a proxy 502, or a hang until Cloudflare gives up with a 524).
    server.keepAliveTimeout = 65_000;
    server.headersTimeout   = 66_000;
    startSdeAutoUpdate();
    startLocationPoller();
    startWhSweeper();
    startConnLifetimeSweeper();
    startIskDonationPoller();
    startAccessRevalidation();
    startKillFeed();
    startPvpHistory();
    startKillStore();
    startDscanSweeper();
    startSightingSweeper();
    startMapAuditPruner();
    startMapReplay();
    startFreezeDetector();
    startHangWatchdog();
    startBlueLootRefresher();
    // The usage report (admin Reports > Usage): ready before the first viewer.
    // Only where GA is set up, i.e. the site that collects the pings.
    if (gaConfigured()) warmUsageReport();
    void startTelemetry();
  })
  .catch((err) => { console.error('Migration failed:', err); process.exit(1); });
