import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { app } from './server/app.ts';
import { telegramBot } from './server/telegramBot.ts';

function resolveCliArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

const parsedPort = Number.parseInt(resolveCliArg('--port') || '3000', 10);
const PORT = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000;
const HOST = resolveCliArg('--host') || '0.0.0.0';

async function startServer() {
  const distDir = path.resolve(process.cwd(), 'dist');
  const useViteDev =
    process.env.NODE_ENV !== 'production' || !fs.existsSync(path.join(distDir, 'index.html'));

  let viteServer: { close: () => Promise<void> } | null = null;

  if (useViteDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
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
    process.exit(1);
  });

  const shutdown = () => {
    telegramBot.stop();
    httpServer.close(() => {
      void viteServer?.close().finally(() => process.exit(0));
      if (!viteServer) process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
