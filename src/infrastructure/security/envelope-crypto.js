/**
 * Versioned AES-256-GCM envelope encryption with a pluggable KEK provider.
 *
 * Each envelope gets a fresh random 256-bit DEK. Only the wrapped DEK is
 * persisted. AAD binds ciphertext to its database identity and purpose.
 * Plaintext and DEK buffers are best-effort zeroized by this module; callers
 * must zeroize plaintext returned by decrypt() after use.
 */
import crypto from 'node:crypto';
import { assertEnvelopeKeyProvider } from './envelope-key-provider.js';

const VERSION = 1;
const ALGORITHM = 'aes-256-gcm';
const DEK_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_PLAINTEXT_BYTES = 64 * 1024;

function aadBuffer(aad) {
  if (typeof aad !== 'string' || aad.length < 1 || Buffer.byteLength(aad, 'utf8') > 1024) {
    throw new TypeError('Envelope AAD must be a non-empty string of at most 1024 characters');
  }
  return Buffer.from(aad, 'utf8');
}

function assertEnvelope(envelope) {
  if (!envelope || envelope.version !== VERSION || envelope.algorithm !== ALGORITHM ||
      typeof envelope.ciphertext !== 'string' || envelope.ciphertext.length > MAX_PLAINTEXT_BYTES * 2 || !/^(?:[a-f0-9]{2})+$/i.test(envelope.ciphertext) ||
      typeof envelope.iv !== 'string' || !/^[a-f0-9]{24}$/i.test(envelope.iv) ||
      typeof envelope.authTag !== 'string' || !/^[a-f0-9]{32}$/i.test(envelope.authTag) ||
      typeof envelope.wrappedKey !== 'string' || envelope.wrappedKey.length > 4128 ||
      !/^vault:v[1-9][0-9]*:[A-Za-z0-9+/=]+$/.test(envelope.wrappedKey) ||
      !Number.isSafeInteger(envelope.keyVersion) || envelope.keyVersion < 1 ||
      Number(envelope.wrappedKey.split(':')[1].slice(1)) !== envelope.keyVersion) {
    throw new Error('Invalid or unsupported encrypted envelope');
  }
  const body = envelope.wrappedKey.split(':')[2];
  if (Buffer.from(body, 'base64').toString('base64') !== body) throw new Error('Invalid or unsupported encrypted envelope');
}

export function createEnvelopeCrypto(keyProvider) {
  assertEnvelopeKeyProvider(keyProvider);

  return Object.freeze({
    version: VERSION,
    provider: 'wrapped-dek',

    async encrypt(plaintext, { aad } = {}) {
      if (!(typeof plaintext === 'string' || Buffer.isBuffer(plaintext))) {
        throw new TypeError('Plaintext must be a string or Buffer');
      }
      const length = Buffer.isBuffer(plaintext) ? plaintext.length : Buffer.byteLength(plaintext, 'utf8');
      if (length < 1 || length > MAX_PLAINTEXT_BYTES) throw new RangeError('Plaintext size is outside the supported range');
      const authenticatedData = aadBuffer(aad);
      const input = Buffer.from(plaintext);
      let dek;
      try {
        dek = crypto.randomBytes(DEK_BYTES);
        const iv = crypto.randomBytes(IV_BYTES);
        const cipher = crypto.createCipheriv(ALGORITHM, dek, iv, { authTagLength: TAG_BYTES });
        cipher.setAAD(authenticatedData);
        const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
        let ciphertextHex;
        try {
          ciphertextHex = ciphertext.toString('hex');
        } finally {
          ciphertext.fill(0);
        }
        const wrapped = await keyProvider.wrapKey(dek);
        if (!wrapped || typeof wrapped.wrappedKey !== 'string' ||
            !Number.isSafeInteger(wrapped.keyVersion) || wrapped.keyVersion < 1) {
          throw new Error('Key provider returned an invalid wrapped DEK');
        }
        const result = {
          version: VERSION,
          algorithm: ALGORITHM,
          ciphertext: ciphertextHex,
          iv: iv.toString('hex'),
          authTag: cipher.getAuthTag().toString('hex'),
          wrappedKey: wrapped.wrappedKey,
          keyVersion: wrapped.keyVersion
        };
        assertEnvelope(result);
        return Object.freeze(result);
      } finally {
        dek?.fill(0);
        input.fill(0);
        authenticatedData.fill(0);
      }
    },

    async decrypt(envelope, { aad } = {}) {
      assertEnvelope(envelope);
      const authenticatedData = aadBuffer(aad);
      const dek = await keyProvider.unwrapKey(envelope.wrappedKey);
      if (!Buffer.isBuffer(dek) || dek.length !== DEK_BYTES) {
        if (Buffer.isBuffer(dek)) dek.fill(0);
        authenticatedData.fill(0);
        throw new Error('Key provider returned an invalid DEK');
      }
      let firstChunk;
      try {
        const decipher = crypto.createDecipheriv(
          ALGORITHM, dek, Buffer.from(envelope.iv, 'hex'), { authTagLength: TAG_BYTES }
        );
        decipher.setAAD(authenticatedData);
        decipher.setAuthTag(Buffer.from(envelope.authTag, 'hex'));
        firstChunk = decipher.update(Buffer.from(envelope.ciphertext, 'hex'));
        const finalChunk = decipher.final();
        const plaintext = Buffer.concat([firstChunk, finalChunk]);
        finalChunk.fill(0);
        return plaintext;
      } catch (cause) {
        throw new Error('Envelope authentication failed', { cause });
      } finally {
        firstChunk?.fill(0);
        dek.fill(0);
        authenticatedData.fill(0);
      }
    }
  });
}
