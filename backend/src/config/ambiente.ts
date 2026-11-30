import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

// Permite ativação cross-platform (Windows/Linux) via scripts npm start (--production) e npm run dev (--dev)
if (!process.env.NODE_ENV) {
  if (process.argv.includes('--production')) {
    process.env.NODE_ENV = 'production';
  } else if (process.argv.includes('--dev')) {
    process.env.NODE_ENV = 'development';
  }
}

export function isHostLoopback(host?: string): boolean {
  const normalizado = (host || '').trim().toLowerCase();
  return !normalizado || normalizado === '127.0.0.1' || normalizado === 'localhost' || normalizado === '::1';
}

export function isModoProducao(): boolean {
  return process.env.NODE_ENV === 'production';
}

export function isAmbienteDesenvolvimentoOuTeste(): boolean {
  const env = (process.env.NODE_ENV || '').trim().toLowerCase();
  return env === 'development' || env === 'test';
}

/**
 * Postura secure-by-default para o servidor HTTP:
 * qualquer execução que não declare explicitamente NODE_ENV=development ou test
 * (ou que escute fora de loopback) opera em modo restrito de produção.
 */
export function isServidorSeguroEstrito(): boolean {
  if (isModoProducao()) return true;
  if (!isHostLoopback(process.env.HOST)) return true;
  return !isAmbienteDesenvolvimentoOuTeste();
}

export function extrairOrigemValida(urlOuOrigem?: string): string | null {
  if (!urlOuOrigem) return null;
  try {
    const parsed = new URL(urlOuOrigem);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isOrigemLocalEstrita(origem?: string): boolean {
  if (!origem) return false;
  try {
    const parsed = new URL(origem);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
  } catch {
    return false;
  }
}

export function obterOrigensPermitidas(): string[] {
  const brutas = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map(origin => extrairOrigemValida(origin.trim()))
    .filter((o): o is string => Boolean(o));

  const origemAppPublica = extrairOrigemValida(process.env.APP_PUBLIC_URL?.trim());
  const conjunto = new Set<string>(brutas);
  if (origemAppPublica) conjunto.add(origemAppPublica);

  if (conjunto.size === 0 && !isServidorSeguroEstrito()) {
    conjunto.add('http://localhost:5173');
  }
  return [...conjunto];
}

export function obterOrigemPropriaConfiavel(protocol: string, hostHeader?: string): string | null {
  if (isServidorSeguroEstrito()) {
    return extrairOrigemValida(process.env.APP_PUBLIC_URL?.trim());
  }
  if (!hostHeader) return null;
  return extrairOrigemValida(`${protocol}://${hostHeader}`);
}

export function validarAmbienteBootServidor(): void {
  if (!isHostLoopback(process.env.HOST) && !isModoProducao()) {
    throw new Error(
      'Segurança: recusando iniciar o servidor fora de loopback sem NODE_ENV=production explícito.'
    );
  }
  if (!isAmbienteDesenvolvimentoOuTeste() && !isModoProducao()) {
    // Promove execução sem NODE_ENV para produção estrita (fail-closed)
    process.env.NODE_ENV = 'production';
  }
  if (isModoProducao()) {
    const origens = obterOrigensPermitidas();
    if (origens.length === 0) {
      throw new Error(
        'Em produção, configure explicitamente CORS_ORIGINS e/ou APP_PUBLIC_URL com origens HTTPS válidas.'
      );
    }
    const temHttpInseguro = origens.some(o => !o.startsWith('https://'));
    if (temHttpInseguro) {
      throw new Error(
        'Em produção, todas as origens em CORS_ORIGINS e APP_PUBLIC_URL devem utilizar HTTPS (https://).'
      );
    }
    const temLocalhostEmProd = origens.some(o => isOrigemLocalEstrita(o));
    if (temLocalhostEmProd && process.env.ALLOW_LOCALHOST_CORS_IN_PROD !== 'true') {
      throw new Error(
        'Em produção, CORS_ORIGINS/APP_PUBLIC_URL não deve conter localhost/127.0.0.1 (defina o domínio real da clínica).'
      );
    }
  }
}
