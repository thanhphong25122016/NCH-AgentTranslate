import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface ServerConfig {
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  masterKey: Buffer;
  publicUrl: string;
  webDistDir: string;
}

function loadOrCreateMasterKey(dataDir: string): Buffer {
  const envSecret = process.env.NCH_MASTER_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }

  const keyFile = path.join(dataDir, '.vault.key');
  if (fs.existsSync(keyFile)) {
    const hex = fs.readFileSync(keyFile, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      return Buffer.from(hex, 'hex');
    }
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, generated.toString('hex'), { mode: 0o600 });
  return generated;
}

export function loadConfig(): ServerConfig {
  const port = Number.parseInt(process.env.PORT ?? '3080', 10) || 3080;
  const host = process.env.HOST ?? '0.0.0.0';
  const defaultDataDir = path.resolve(__dirname, '../../../data');
  const dataDir = path.resolve(process.env.NCH_DATA_DIR ?? defaultDataDir);
  fs.mkdirSync(dataDir, { recursive: true });

  const dbPath = path.join(dataDir, 'nch-translate.db');
  const masterKey = loadOrCreateMasterKey(dataDir);
  const publicUrl = (process.env.NCH_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');
  const webDistDir = path.resolve(__dirname, '../../web/dist');

  return {
    port,
    host,
    dataDir,
    dbPath,
    masterKey,
    publicUrl,
    webDistDir,
  };
}
