// Conta do jogo (Firebase Authentication): o jogador entra no servidor com a conta que criou no launcher,
// sem senha. O jogo manda no "hello" um ID token do Firebase (JWT assinado pelo Google, vale 1 hora);
// o servidor confere a assinatura com as chaves públicas do Google e os campos do token, sem precisar
// de chave secreta nem de SDK: só do id do projeto (cfg.gameAccounts.projectId).
//
// Do token sai o uid (identidade fixa da conta) e o nome de jogador (displayName). O servidor prende cada
// nome ao uid que entrou com ele primeiro (src/players.js).

import crypto from 'node:crypto';

const CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const SKEW_S = 120; // tolerância de relógio entre o servidor e o Google

export class TokenError extends Error {}

function b64json(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/** Chaves públicas do Google (kid -> KeyObject), em cache até o max-age que o Google manda. */
async function fetchGoogleKeys() {
  const res = await fetch(CERTS_URL, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`chaves do Google: HTTP ${res.status}`);
  const certs = await res.json();
  const keys = new Map();
  for (const [kid, pem] of Object.entries(certs)) keys.set(kid, new crypto.X509Certificate(pem).publicKey);
  const m = /max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '');
  return { keys, ttlMs: (m ? Number(m[1]) : 3600) * 1000 };
}

export class GameAccounts {
  /**
   * projectId: id do projeto Firebase. fetchKeys (testes): () => Promise<{ keys: Map<kid, KeyObject>, ttlMs }>.
   */
  constructor({ projectId, fetchKeys = fetchGoogleKeys, now = () => Date.now() } = {}) {
    this.projectId = projectId;
    this.fetchKeys = fetchKeys;
    this.now = now;
    this._keys = null;
    this._keysUntil = 0;
    this._loading = null;
  }

  async _key(kid) {
    if (!this._keys || this.now() >= this._keysUntil || !this._keys.has(kid)) {
      // uma busca por vez; kid desconhecido força buscar de novo (o Google troca as chaves de tempos em tempos)
      this._loading ??= this.fetchKeys()
        .then(({ keys, ttlMs }) => {
          this._keys = keys;
          this._keysUntil = this.now() + ttlMs;
        })
        .finally(() => {
          this._loading = null;
        });
      await this._loading;
    }
    return this._keys.get(kid);
  }

  /**
   * Confere um ID token. Devolve { uid, name, email, emailVerified } ou lança TokenError (token ruim)
   * ou Error (não deu para buscar as chaves do Google).
   */
  async verify(token) {
    if (typeof token !== 'string' || token.length > 4096) throw new TokenError('token ausente');
    const parts = token.split('.');
    if (parts.length !== 3) throw new TokenError('token malformado');
    let header, claims;
    try {
      header = b64json(parts[0]);
      claims = b64json(parts[1]);
    } catch {
      throw new TokenError('token malformado');
    }
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new TokenError('algoritmo inválido');
    const key = await this._key(header.kid);
    if (!key) throw new TokenError('chave desconhecida');
    const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
    if (!ok) throw new TokenError('assinatura inválida');
    const now = Math.floor(this.now() / 1000);
    if (claims.aud !== this.projectId) throw new TokenError('token de outro projeto');
    if (claims.iss !== `https://securetoken.google.com/${this.projectId}`) throw new TokenError('emissor inválido');
    if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 128) throw new TokenError('conta inválida');
    if (!(claims.exp > now - SKEW_S)) throw new TokenError('token expirado');
    if (!(claims.iat <= now + SKEW_S)) throw new TokenError('token do futuro');
    if (claims.auth_time !== undefined && !(claims.auth_time <= now + SKEW_S)) throw new TokenError('token do futuro');
    return {
      uid: claims.sub,
      name: typeof claims.name === 'string' ? claims.name : '',
      email: typeof claims.email === 'string' ? claims.email : '',
      emailVerified: claims.email_verified === true,
    };
  }
}
