/**
 * Šifrování tajných údajů provozoven (např. token Fio) před uložením do databáze.
 * AES-GCM s klíčem odvozeným z proměnné SECRETS_KEY (mimo databázi). Formát: v2.<iv>.<šifra> (base64url);
 * v2 váže šifru na provozovnu a název údaje (additional data „<clinicId>:<key>“) – šifru z jiného řádku
 * databáze nejde podstrčit jiné provozovně. Starší v1 (bez vazby) se jen čte.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array {
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad), (c) => c.charCodeAt(0));
}

async function keyFrom(material: string): Promise<CryptoKey> {
  if (material.length < 32) throw new Error('Klíč pro šifrování (SECRETS_KEY) musí mít aspoň 32 znaků.');
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(material));
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** Vazba šifry na místo uložení: provozovna a název údaje (např. „<clinicId>:fio_token“). */
export const secretContext = (clinicId: string, key: string): string => `${clinicId}:${key}`;

export async function encryptSecret(material: string, plaintext: string, context: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(context) }, await keyFrom(material), enc.encode(plaintext)),
  );
  return `v2.${b64url(iv)}.${b64url(data)}`;
}

export async function decryptSecret(material: string, ciphertext: string, context: string): Promise<string> {
  const [v, iv, data] = ciphertext.split('.');
  if ((v !== 'v1' && v !== 'v2') || !iv || !data) throw new Error('Neznámý formát tajného údaje.');
  const params: AesGcmParams = v === 'v2' ? { name: 'AES-GCM', iv: fromB64url(iv), additionalData: enc.encode(context) } : { name: 'AES-GCM', iv: fromB64url(iv) };
  const plain = await crypto.subtle.decrypt(params, await keyFrom(material), fromB64url(data));
  return dec.decode(plain);
}
