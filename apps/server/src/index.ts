import fs from 'node:fs';
import path from 'node:path';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import { loadConfig, type ServerConfig } from './config.js';
import { TranslateDatabase } from './db.js';
import { LiveRoomManager } from './rooms.js';
import { registerApiRoutes } from './routes.js';
import { attachWebSocketHandler } from './wsHandler.js';

export async function createAppServer(customConfig?: Partial<ServerConfig>) {
  const config = { ...loadConfig(), ...customConfig };
  const db = new TranslateDatabase(config.dbPath, config.masterKey);
  const roomManager = new LiveRoomManager(config.publicUrl);

  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? 'info',
    },
    bodyLimit: 25 * 1024 * 1024,
  });

  await app.register(cors, { origin: true });
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024 } });
  await app.register(websocket);

  registerApiRoutes(app, db, roomManager);

  app.get('/ws', { websocket: true }, (socket) => {
    attachWebSocketHandler(socket, db, roomManager);
  });

  // Serve built Web/PWA client if present
  if (fs.existsSync(config.webDistDir)) {
    await app.register(fastifyStatic, {
      root: config.webDistDir,
      prefix: '/',
    });

    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html');
    });
  } else {
    app.get('/', async () => ({
      service: 'NCH-AgentTranslate Server',
      message: 'Backend API is running. Build apps/web or run Vite dev server for UI.',
      health: '/api/health',
    }));
  }

  app.addHook('onClose', async () => {
    db.close();
  });

  return { app, config, db, roomManager };
}

const isMainModule =
  Boolean(process.argv[1]) &&
  (path.resolve(process.argv[1]).endsWith(path.join('server', 'dist', 'index.js')) ||
    path.resolve(process.argv[1]).endsWith(path.join('server', 'src', 'index.ts')));

if (isMainModule) {
  const { app, config } = await createAppServer();
  try {
    await app.listen({ port: config.port, host: config.host });
    app.log.info(
      `NCH-AgentTranslate server listening at http://${config.host}:${config.port} (DB: ${config.dbPath})`
    );
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}
