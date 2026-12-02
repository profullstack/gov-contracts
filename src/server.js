import { serve } from '@hono/node-server';
import { app } from './app.js';
import { bootProfile } from './pipeline.js';
import { startDaemon, getDaemon } from './pipeline.js';

const port = Number(process.env.PORT || 8080);
const hostname = process.env.HOST || '0.0.0.0';

bootProfile();
serve({ fetch: app.fetch, port, hostname }, () => {
  console.log(`gov-contracts listening on http://${hostname}:${port}`);
  startDaemon();
});

const stop = () => Promise.resolve(getDaemon()?.stop()).finally(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
