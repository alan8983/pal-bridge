// Messages are sealed at rest: the database, its key and this code together cannot open a stored message.
//
// Every connected Agent has an X25519 private key. An OAuth Agent's is a random seed, stored only encrypted under its
// current access token and again under its current refresh token (wrapSeed), so a refresh hands the same key to the new
// pair. An operator key (admin.ts), and any token from before refresh tokens, is its own seed (openerOf, HKDF). The
// server keeps only token hashes (to log in), the wrapped seeds and the public key (to seal), so opening needs a token,
// which the server holds only while it answers a request. A message is encrypted once with a random key, and that key
// is wrapped for every Agent of the sender and the receiver.
//
// Not end-to-end: the text passes through this process when it is sent and when it is read.
import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync,
  randomBytes, type KeyObject,
} from 'node:crypto';

/** hash: the Agent's id (tokens.token_hash): its token's SHA-256 for a self-seeded token, a random id for an OAuth Agent. */
export type Opener = { hash: string; seed: Buffer };
export type Recipient = { token_hash: string; pub: string };

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const openerOf = (token: string): Opener =>
  ({ hash: tokenHash(token), seed: Buffer.from(hkdfSync('sha256', token, '', 'hc message key v1', 32)) });

const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex'); // DER header in front of a raw 32-byte private key
const privateOf = (o: Opener) => createPrivateKey({ key: Buffer.concat([PKCS8_X25519, o.seed]), format: 'der', type: 'pkcs8' });
const exportPub = (k: KeyObject) => k.export({ format: 'der', type: 'spki' }).toString('base64');
const importPub = (s: string) => createPublicKey({ key: Buffer.from(s, 'base64'), format: 'der', type: 'spki' });
export const pubOf = (o: Opener) => exportPub(createPublicKey(privateOf(o)));

const IV = 12, TAG = 16;
function encrypt(key: Buffer, data: Buffer, aad: string): string {
  const iv = randomBytes(IV), c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(aad));
  return Buffer.concat([iv, c.update(data), c.final(), c.getAuthTag()]).toString('base64');
}
function decrypt(key: Buffer, box: string, aad: string): Buffer {
  const b = Buffer.from(box, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, IV), { authTagLength: TAG }).setAAD(Buffer.from(aad)).setAuthTag(b.subarray(-TAG));
  return Buffer.concat([d.update(b.subarray(IV, -TAG)), d.final()]);
}
const seedKey = (token: string) => Buffer.from(hkdfSync('sha256', token, '', 'hc seed wrap v1', 32));
/** id (the Agent's) as aad: a wrapped seed moved to another Agent's row does not open. */
export const wrapSeed = (seed: Buffer, token: string, id: string) => encrypt(seedKey(token), seed, id);
export const unwrapSeed = (box: string, token: string, id: string) => decrypt(seedKey(token), box, id);

const wrapKey = (privateKey: KeyObject, publicKey: KeyObject, eph: string, pub: string) =>
  Buffer.from(hkdfSync('sha256', diffieHellman({ privateKey, publicKey }), '', `hc wrap v1|${eph}|${pub}`, 32));

/** aad ties the box to its row (id, sender, receiver), so rows cannot be swapped around in the database. */
export function seal(text: string, to: Recipient[], aad: string): { text: string; keys: string } {
  const key = randomBytes(32), eph = generateKeyPairSync('x25519'), ephPub = exportPub(eph.publicKey);
  const wrapped = Object.fromEntries(to.map((r) =>
    [r.token_hash, encrypt(wrapKey(eph.privateKey, importPub(r.pub), ephPub, r.pub), key, aad)]));
  return { text: encrypt(key, Buffer.from(text), aad), keys: JSON.stringify({ eph: ephPub, wrapped }) };
}

/** The text, or null if this Agent was not among the recipients (it was connected after the message was sent). */
export function open(m: { text: string; keys: string }, o: Opener, aad: string): string | null {
  const { eph, wrapped } = JSON.parse(m.keys) as { eph: string; wrapped: Record<string, string> };
  if (!wrapped[o.hash]) return null;
  const key = decrypt(wrapKey(privateOf(o), importPub(eph), eph, pubOf(o)), wrapped[o.hash], aad);
  return decrypt(key, m.text, aad).toString();
}
