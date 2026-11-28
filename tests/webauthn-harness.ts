/**
 * A tiny software authenticator, enough to drive WebAuthn end to end in tests.
 *
 * It produces the two payloads a browser would hand the server (attestation and
 * assertion) signed with a real P-256 key, so verification code is exercised
 * with genuine cryptography rather than fixtures copied from a device.
 */

export const bytes = (...values: number[]) => new Uint8Array(values)

export function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

export function toBase64Url(value: Uint8Array): string {
  let binary = ''
  for (const byte of value) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
  const out = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1)
    out[index] = binary.charCodeAt(index)
  return out
}

export const sha256 = async (data: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', data))

const utf8 = (text: string) => new TextEncoder().encode(text)

/** Minimal CBOR writer: integers, text, byte strings, maps and arrays. */
function cborWrite(value: unknown): Uint8Array {
  const head = (major: number, size: number): Uint8Array => {
    if (size < 24) return bytes((major << 5) | size)
    if (size < 0x100) return bytes((major << 5) | 24, size)
    if (size < 0x10000)
      return bytes((major << 5) | 25, size >> 8, size & 0xff)
    return bytes(
      (major << 5) | 26,
      (size >>> 24) & 0xff,
      (size >>> 16) & 0xff,
      (size >>> 8) & 0xff,
      size & 0xff,
    )
  }
  if (typeof value === 'number') {
    return value >= 0
      ? head(0, value)
      : head(1, -1 - value)
  }
  if (value instanceof Uint8Array)
    return concat(head(2, value.length), value)
  if (typeof value === 'string') {
    const encoded = utf8(value)
    return concat(head(3, encoded.length), encoded)
  }
  if (Array.isArray(value)) return concat(head(4, value.length), ...value.map(cborWrite))
  const entries = Object.entries(value as Record<string, unknown>)
  const parts: Uint8Array[] = []
  for (const [key, item] of entries) {
    const numeric = /^-?\d+$/.test(key)
    parts.push(cborWrite(numeric ? Number(key) : key), cborWrite(item))
  }
  return concat(head(5, entries.length), ...parts)
}

export const cbor = (value: unknown) => cborWrite(value)

/** A fresh ES256 credential, the way a platform authenticator makes one. */
export async function newCredential() {
  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const raw = new Uint8Array(
    (await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer,
  )
  // Raw exports are 0x04 || X(32) || Y(32).
  const x = raw.slice(1, 33)
  const y = raw.slice(33, 65)
  return {
    pair,
    credId: crypto.getRandomValues(new Uint8Array(16)),
    coseKey: cbor({
      1: 2, // EC2
      3: -7, // ES256
      '-1': 1, // P-256
      '-2': x,
      '-3': y,
    }),
  }
}

type Created = Awaited<ReturnType<typeof newCredential>>

const clientData = (type: string, challenge: string, origin: string) =>
  utf8(JSON.stringify({ type, challenge, origin, crossOrigin: false }))

const authData = (
  rpID: string,
  flags: number,
  signCount: number,
  credential?: Created,
) => {
  const fixed = concat(
    // rpIdHash is filled in by the caller below.
    new Uint8Array(32),
    bytes(flags, (signCount >>> 24) & 0xff, (signCount >>> 16) & 0xff, (signCount >>> 8) & 0xff, signCount & 0xff),
  )
  if (!credential) return fixed
  const length = credential.credId.length
  return concat(
    fixed,
    // AAGUID: 16 zero bytes for a soft authenticator.
    new Uint8Array(16),
    bytes((length >> 8) & 0xff, length & 0xff),
    credential.credId,
    credential.coseKey,
  )
}

/** DER wrapper, because many WebAuthn verifiers expect DER ECDSA signatures. */
function rawToDer(signature: Uint8Array): Uint8Array {
  const trim = (part: Uint8Array) => {
    let index = 0
    while (index < part.length - 1 && part[index] === 0) index += 1
    const trimmed = part.slice(index)
    return trimmed[0]! & 0x80 ? concat(bytes(0), trimmed) : trimmed
  }
  const r = trim(signature.slice(0, 32))
  const s = trim(signature.slice(32))
  const body = concat(bytes(2, r.length), r, bytes(2, s.length), s)
  return concat(bytes(0x30, body.length), body)
}

export async function registrationResponse(input: {
  rpID: string
  origin: string
  challenge: string
  credential: Created
  userVerified?: boolean
}) {
  const { rpID, origin, challenge, credential } = input
  const uv = input.userVerified === false ? 0 : 0x04
  const flags = 0x41 | uv // attestedCredentialData + user present
  const data = concat(await sha256(utf8(rpID)), authData(rpID, flags, 0, credential).slice(32))
  const attestationObject = cbor({
    fmt: 'none',
    attStmt: {},
    authData: data,
  })
  return {
    id: toBase64Url(credential.credId),
    rawId: toBase64Url(credential.credId),
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: toBase64Url(clientData('webauthn.create', challenge, origin)),
      attestationObject: toBase64Url(attestationObject),
      transports: ['internal'],
    },
  }
}

export async function assertionResponse(input: {
  rpID: string
  origin: string
  challenge: string
  credential: Created
  signCount?: number
  userVerified?: boolean
  der?: boolean
}) {
  const { rpID, origin, challenge, credential } = input
  const uv = input.userVerified === false ? 0 : 0x04
  const flags = 0x01 | uv
  const signCount = input.signCount ?? 1
  const data = concat(
    await sha256(utf8(rpID)),
    authData(rpID, flags, signCount).slice(32),
  )
  const clientBytes = clientData('webauthn.get', challenge, origin)
  const signed = concat(data, await sha256(clientBytes))
  const raw = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      credential.pair.privateKey,
      signed,
    ),
  )
  const signature = input.der === false ? raw : rawToDer(raw)
  return {
    id: toBase64Url(credential.credId),
    rawId: toBase64Url(credential.credId),
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: toBase64Url(clientBytes),
      authenticatorData: toBase64Url(data),
      signature: toBase64Url(signature),
      userHandle: null,
    },
  }
}
