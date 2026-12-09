import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import fs from 'fs';
import helmet from 'helmet';
import path from 'path';
import { env } from './config/env';
import { csrfMiddleware } from './middleware/csrfMiddleware';
import { attachRequestId, errorMiddleware } from './middleware/errorMiddleware';
import { adminRouter } from './routes/adminRoutes';
import { authRouter } from './routes/authRoutes';
import { eventRouter } from './routes/eventRoutes';
import { mediaRouter } from './routes/mediaRoutes';
import { onboardingRouter } from './routes/onboardingRoutes';
import { round1Router } from './routes/round1Routes';
import { round2Router } from './routes/round2Routes';
import { round3Router } from './routes/round3Routes';
import { round4Router } from './routes/round4Routes';
import { round5Router } from './routes/round5Routes';
import { superAdminRouter } from './routes/superAdminRoutes';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(attachRequestId);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'blob:', 'data:'],
          mediaSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
    })
  );

  app.use(
    cors({
      origin: env.FRONTEND_ORIGIN,
      credentials: true,
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '64kb' }));
  app.use(csrfMiddleware);

  // Serve public non-sensitive assets (banners, pre-gen villain portraits)
  app.use('/public-media', express.static(path.resolve(env.UPLOAD_ROOT, 'public')));

  app.use('/api/v1', eventRouter);
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/onboarding', onboardingRouter);
  app.use('/api/v1/media', mediaRouter);
  app.use('/api/v1/round1', round1Router);
  app.use('/api/v1/round2', round2Router);
  app.use('/api/v1/round3', round3Router);
  app.use('/api/v1/round4', round4Router);
  app.use('/api/v1/round5', round5Router);
  app.use('/api/v1/admin', adminRouter);
  app.use('/api/v1/super-admin', superAdminRouter);

  if (env.SERVE_FRONTEND === 'true') {
    const frontendDist = path.join(env.PROJECT_ROOT, 'frontend', 'dist');
    if (fs.existsSync(frontendDist)) {
      app.use(
        express.static(frontendDist, {
          setHeaders: (res, filePath) => {
            if (filePath.endsWith('index.html')) {
              res.setHeader('Cache-Control', 'no-cache');
            }
          },
        })
      );
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/') || req.path.startsWith('/public-media/')) {
          return next();
        }
        return res.sendFile(path.join(frontendDist, 'index.html'));
      });
    }
  }

  app.use(errorMiddleware);
  return app;
}
