function encoder(): TextEncoder {
  return new TextEncoder();
}

async function deriveKey(secret: string): Promise<CryptoKey> {
  const material = encoder().encode(secret);
  const hash = await crypto.subtle.digest('SHA-256', material);
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function encryptSecret(
  plaintext: string,
  sessionSecret: string
): Promise<string> {
  if (!plaintext) return '';
  const key = await deriveKey(sessionSecret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder().encode(plaintext)
  );
  const combined = new Uint8Array(iv.length + enc.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(enc), iv.length);
  return btoa(String.fromCharCode(...combined));
}

export async function decryptSecret(
  ciphertext: string,
  sessionSecret: string
): Promise<string> {
  if (!ciphertext) return '';
  const key = await deriveKey(sessionSecret);
  const raw = Uint8Array.from(atob(ciphertext), (c) => c.charCodeAt(0));
  const iv = raw.slice(0, 12);
  const data = raw.slice(12);
  const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  return new TextDecoder().decode(dec);
}

export async function hashToken(token: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    encoder().encode(token)
  );
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function randomId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}