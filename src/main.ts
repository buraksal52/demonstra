import { loadConfig } from './config.ts';
import { buildServer } from './server.ts';
import { jsonLog } from './log.ts';

const config = loadConfig();
const { app } = buildServer(config, { log: jsonLog });
await app.listen({ host: config.host, port: config.port });
jsonLog('server_started', { host: config.host, port: config.port, auth: Boolean(config.authPassword), publicOrigin: config.publicOrigin });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { jsonLog('server_stopping', { signal }); void app.close().then(() => process.exit(0)); });
