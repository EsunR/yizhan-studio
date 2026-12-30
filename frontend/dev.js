import { createServer } from 'vite';
import path from 'node:path';
export const createDevServer = () =>
  createServer({
    configFile: path.join(import.meta.dirname, 'vite.config.js'),
    server: { middlewareMode: true, host: '127.0.0.1' },
  });
