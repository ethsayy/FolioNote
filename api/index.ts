import type { Request, Response } from 'express';
import { createApp } from '../src/server/app';

let cachedApp: ReturnType<typeof createApp> | null = null;

export default function handler(req: Request, res: Response) {
  try {
    if (!cachedApp) {
      cachedApp = createApp();
    }
    return cachedApp(req, res);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Server configuration error.';
    res.status(503).json({ error: message });
  }
}
