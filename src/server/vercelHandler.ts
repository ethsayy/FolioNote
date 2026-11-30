import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Request, Response } from 'express';
import { createApp } from './app';

let cachedApp: ReturnType<typeof createApp> | null = null;

function sendJsonError(res: ServerResponse, statusCode: number, error: string): void {
  if (res.headersSent || res.writableEnded) {
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ error }));
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  try {
    if (!cachedApp) {
      cachedApp = createApp();
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      res.on('finish', done);
      res.on('close', done);
      res.on('error', done);
      cachedApp!(req as Request, res as Response);
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Server configuration error.';
    sendJsonError(res, 503, message);
  }
}
