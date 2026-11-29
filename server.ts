import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { app } from './server/app.ts';
import { telegramBot } from './server/telegramBot.ts';

const PORT = 3000;
const HOST = '0.0.0.0';

async function startServer() {
  const distDir = path.resolve(process.cwd(), 'dist');
  const useViteDev = process.env.VITE_DEV === '1' || !fs.existsSync(path.join(distDir, 'index.html'));

  if (useViteDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`[Number Servi Bot] Server listening on http://${HOST}:${PORT}`);
    void telegramBot.startIfConfigured();
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
