import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { app } from './server/app.ts';
import { db } from './server/db.ts';
import { telegramBot } from './server/telegramBot.ts';

function resolveCliArg(flag: string): string | undefined {
  const prefix = `${flag}=`;
  for (let i = 0; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg === flag && i + 1 < process.argv.length) {
      return process.argv[i + 1];
    }
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return undefined;
}

const parsedPort = Number.parseInt(resolveCliArg('--port') || process.env.PORT || '3000', 10);
const PORT = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000;
const HOST = resolveCliArg('--host') || process.env.HOST || '0.0.0.0';

async function startServer() {
  const distDir = path.resolve(process.cwd(), 'dist');
  const useViteDev =
    process.env.NODE_ENV !== 'production' || !fs.existsSync(path.join(distDir, 'index.html'));

  let viteServer: {
    middlewares: express.RequestHandler;
    close: () => Promise<void>;
  } | null = null;
  let viteReady: Promise<{
    middlewares: express.RequestHandler;
    close: () => Promise<void>;
  }> | null = null;

  if (useViteDev) {
    viteReady = import('vite')
      .then(({ createServer: createViteServer }) =>
        createViteServer({
          server: {
            middlewareMode: true,
            hmr: false,
            ws: false,
          },
          appType: 'spa',
        })
      )
      .then((vite) => {
        viteServer = vite;
        return vite;
      });

    viteReady.catch((err) => {
      console.error('[Number Servi Bot] Vite dev initialization error:', err);
    });

    app.use(async (req, res, next) => {
      try {
        const vite = viteServer ?? (await viteReady!);
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`[Number Servi Bot] Server listening on http://${HOST}:${PORT}`);
    void telegramBot.startIfConfigured();
  });

  httpServer.on('error', (err) => {
    console.error('[Number Servi Bot] HTTP server error:', err);
    db.closePersistence();
    process.exit(1);
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    telegramBot.stop();
    httpServer.close(() => {
      db.closePersistence();
      if (viteServer) {
        void viteServer.close().finally(() => process.exit(0));
      } else {
        process.exit(0);
      }
    });
    setTimeout(() => {
      db.closePersistence();
      process.exit(0);
    }, 2000).unref();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  db.closePersistence();
  process.exit(1);
});
