import { buildApp } from './app';
import { loadConfig, loadDotEnv } from './config';

loadDotEnv();
const cfg = loadConfig();
const app = await buildApp(cfg);

try {
  await app.listen({ port: cfg.port, host: cfg.host });
  app.log.info(`maps=osm(osrm+photon) ai=${cfg.ai.primary ? cfg.ai.provider : 'mock(templates)'} web=${cfg.webDist}`);
} catch (e) {
  app.log.error(e);
  process.exit(1);
}
const stop = () => void app.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
