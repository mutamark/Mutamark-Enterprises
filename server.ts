import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import foundationRouter from './src/server/routes/foundation.ts';
import phase2Router from './src/server/routes/phase2.ts';
import phase3Router from './src/server/routes/phase3.ts';
import phase4Router from './src/server/routes/phase4.ts';
import phase5Router from './src/server/routes/phase5.ts';
import phase6Router from './src/server/routes/phase6.ts';
import phase7Router from './src/server/routes/phase7.ts';
import phase8Router from './src/server/routes/phase8.ts';
import phase9Router, { phase9PublicRouter } from './src/server/routes/phase9.ts';
import phase10Router from './src/server/routes/phase10.ts';
import authPublicRouter from './src/server/routes/auth-public.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const isProd = process.env['NODE_ENV'] === 'production';

  app.set('trust proxy', 1);

  // Security headers tuned for AI Studio preview iframe + Vite dev
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      frameguard: false,
    }),
  );

  // Rate limiting on API surface
  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 600,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please wait a moment and try again.' },
  });

  // Tighter rate limit for unauthenticated public storefront & lead capture routes
  const publicLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many public requests. Please wait a moment and try again.' },
  });

  // Tighter rate limit for login and password setup routes
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 40,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many sign-in attempts. Please wait a few minutes and try again.' },
  });

  app.use(express.json({ limit: '5mb' }));

  // Lightweight health endpoint (no eager DB query)
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'mutamark-erp', timestamp: new Date().toISOString() });
  });

  app.use('/api/v1', authLimiter, authPublicRouter);
  app.use('/api/v1', publicLimiter, phase9PublicRouter);
  app.use('/api/v1', apiLimiter, foundationRouter, phase2Router, phase3Router, phase4Router, phase5Router, phase6Router, phase7Router, phase8Router, phase9Router, phase10Router);

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env['PORT'] || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Mutamark ERP server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Mutamark ERP server:', err);
  process.exit(1);
});
