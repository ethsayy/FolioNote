import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createApp } from './src/server/app';
import { getServerConfig } from './src/server/env';

function parseCliArgs(argv: string[]): { port?: number; host?: string } {
  let port: number | undefined;
  let host: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isInteger(parsed) && parsed > 0) {
        port = parsed;
      }
      i += 1;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isInteger(parsed) && parsed > 0) {
        port = parsed;
      }
    } else if (arg === '--host' && argv[i + 1]) {
      host = argv[i + 1].trim() || undefined;
      i += 1;
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length).trim() || undefined;
    }
  }
  return { port, host };
}

async function startServer() {
  const config = getServerConfig();
  const cli = parseCliArgs(process.argv.slice(2));
  const listenPort =
    cli.port ??
    (config.nodeEnv !== 'production' && process.env.DEFAULT_APP_PORT
      ? Number(process.env.DEFAULT_APP_PORT) || config.port
      : config.port);
  const listenHost = cli.host ?? '0.0.0.0';
  const app = createApp({ config });

  if (config.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(listenPort, listenHost, () => {
    console.log(
      `FolioNote server listening on http://${listenHost}:${listenPort} (backend: ${config.backendMode})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err instanceof Error ? err.message : err);
  process.exit(1);
});
