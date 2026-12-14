import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import type { AppDeps } from './types.js';
import { AppError, errorHandler } from './lib/errors.js';
import { authenticate } from './auth/middleware.js';
import { authRoutes } from './auth/routes.js';
import { adminSettingsRoutes, publicConfigRoutes } from './modules/settings.js';
import { registerFeatureRoutes } from './routes.js';
import { payRoutes } from './modules/bills.js';

export function createApp(deps: AppDeps): express.Express {
  const { config, pool, logger } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = crypto.randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      // Never log credentials or tokens.
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
      autoLogging: { ignore: (req) => req.url?.startsWith('/api/health') ?? false },
    }),
  );
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          'script-src': ["'self'"],
          'img-src': ["'self'", 'data:'],
          // Only force HTTPS when the deployment actually serves HTTPS (COOKIE_SECURE=true);
          // the local Docker demo runs on plain http://localhost:8080.
          'upgrade-insecure-requests': config.cookieSecure ? [] : null,
        },
      },
      strictTransportSecurity: config.cookieSecure,
    }),
  );
  app.use(cors({ origin: config.appOrigins, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // Health: liveness never touches the DB; readiness does.
  app.get('/api/health/live', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/health/ready', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'database unavailable' });
    }
  });

  app.use('/api/config', publicConfigRoutes(deps));
  app.use('/api/auth', authRoutes(deps));
  // Public: the guest's pay page, opened by scanning a bill's QR code (the link is the credential).
  app.use('/api/pay', payRoutes(deps));

  // Everything below requires a valid access token.
  const api = express.Router();
  api.use(authenticate(deps));
  api.use('/admin/settings', adminSettingsRoutes(deps));
  registerFeatureRoutes(api, deps);
  app.use('/api', api);

  app.use('/api', (_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Endpoint not found')));

  // Production: serve the built React app from the same origin (D10 rule 3).
  if (config.webDistDir && fs.existsSync(config.webDistDir)) {
    const dist = path.resolve(config.webDistDir);
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  app.use(errorHandler(logger));
  return app;
}
