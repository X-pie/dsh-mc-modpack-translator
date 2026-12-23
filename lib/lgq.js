import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const SEED = [1281839467, 564654861, -1640531527, 2135587861]

function uint32(value) {
  const buf = Buffer.alloc(4)
  buf.writeUInt32BE(value >>> 0)
  return buf
}

const KEY = createHash('sha256')
  .update(Buffer.concat(SEED.map((value) => uint32(value))))
  .digest()
const MAC_KEY = createHash('sha256')
  .update(Buffer.concat([KEY, Buffer.from('mac')]))
  .digest()

function keystream(nonce, length) {
  const chunks = []
  let counter = 0
  let total = 0
  while (total < length) {
    const hmac = createHmac('sha256', KEY)
    hmac.update(nonce)
    hmac.update(uint32(counter))
    const block = hmac.digest()
    chunks.push(block)
    total += block.length
    counter += 1
  }
  return Buffer.concat(chunks).subarray(0, length)
}

export function isLgq(text) {
  return typeof text === 'string' && text.startsWith('LGQ1:')
}

export function decodeLgq(text) {
  if (!isLgq(text)) return null
  let encoded = text.slice(5).trim()
  encoded += '='.repeat((4 - (encoded.length % 4)) % 4)
  const raw = Buffer.from(encoded, 'base64')
  if (raw.length < 28) return null
  const nonce = raw.subarray(0, 12)
  const ciphertext = raw.subarray(12, raw.length - 16)
  const tag = raw.subarray(raw.length - 16)
  const expected = createHmac('sha256', MAC_KEY)
    .update(Buffer.concat([nonce, ciphertext]))
    .digest()
    .subarray(0, 16)
  if (tag.length !== expected.length || !timingSafeEqual(tag, expected)) return null
  const stream = keystream(nonce, ciphertext.length)
  const plaintext = Buffer.alloc(ciphertext.length)
  for (let i = 0; i < ciphertext.length; i += 1) plaintext[i] = ciphertext[i] ^ stream[i]
  return plaintext.toString('utf8')
}

export function encodeLgq(text, nonce = randomBytes(12)) {
  const plaintext = Buffer.from(String(text), 'utf8')
  const stream = keystream(nonce, plaintext.length)
  const ciphertext = Buffer.alloc(plaintext.length)
  for (let i = 0; i < plaintext.length; i += 1) ciphertext[i] = plaintext[i] ^ stream[i]
  const tag = createHmac('sha256', MAC_KEY)
    .update(Buffer.concat([nonce, ciphertext]))
    .digest()
    .subarray(0, 16)
  return `LGQ1:${Buffer.concat([nonce, ciphertext, tag]).toString('base64')}`
}
