import { createPublicKey, createVerify } from 'node:crypto'

// Ключ подписи индексов из arduino-cli, DE5CC440A1571670AB6DB7C524A26BAD7F294291.
// github.com/arduino/arduino-cli/blob/9d6a93551b76059a14748f938ac73c8d8159f733/internal/arduino/security/keys/arduino_public.gpg.key
const INDEX_KEY = createPublicKey({ format: 'jwk', key: { kty: 'RSA', e: 'AQAB',
  n: 'yqGo_0v50PCsntvKO00m4-Vp3-oENB8-as4jrl2H1iwmAN_xCxBhRKG1L_i2laWQ1lxoH2ne5FSADCNRYOvj_BQ2GT4SeNVshuK7shh76qweHQTUCjkrFFdHHRCitr85zfNdGgkKlAa8sGve-DoSpJDF4X1oiErSaGBCZp4rRYrTzAN33anFjXBwzimlPg58h21hspot4qnXP5FND_Ow414u02G2Cow8PUx-d-F6k5KDv9ouxXJaK_qsGMamSsvsd2dg1whupCvZMDHotZ-43-_3fl-A2-uEredLOm-eTQ8xQKjQ9XbtAFSIg8hScap_JFDRBh9Wy4OXhgOIYdWiRzt_WOvADSu57-saLfYSp7kIfDJvuwjyh5ECJTMWeEJylnqIYInWHVqw_bM3N9NfJ8KIartNToj1QdC7rQSu970-1moSgrdivW-O7cN2B3OxV8Gi1ORYbkOyiHnFTnWZ-aNOFSTm5_m46hPMWi31wZIK90gz7d7I65qL4zGWcC39ZW2BrLv-OhDaiC6qMGXZyUdsCntmwV0AY8t60aLrMVN8tEPyG4FkJDaUP-bEXmr5wrWV1N_LZLg_LKa03VNnJsbsR2GjQMGOMrLXIQZAuasdjiFlwN04vJ_Z22ows4DfCMPxAAKmY2_cec0jErYG9fEWrGZWGKVrvkbElPx-I8c'
} })

/** Проверяем отдельную бинарную подпись OpenPGP v4/RSA от содержимого индекса. */
export function verifyIndexSignature(index, signature, key = INDEX_KEY) {
  const invalid = () => new Error('Подпись индекса Arduino не совпадает с содержимым.')
  let offset = 1
  let length
  if (signature[0] === 0xc2) {
    length = signature[offset++]
    if (length === 255) { length = signature.readUInt32BE(offset); offset += 4 }
    else if (length >= 192 && length < 224) length = ((length - 192) << 8) + signature[offset++] + 192
    else if (length >= 224) throw invalid()
  } else if (signature[0] === 0x88 || signature[0] === 0x89) {
    offset += 1 + (signature[0] & 1)
    length = signature.readUIntBE(1, offset - 1)
  } else throw invalid()
  if (length !== signature.length - offset || length < 12) throw invalid()
  const body = signature.subarray(offset)
  const algorithm = { 8: 'sha256', 9: 'sha384', 10: 'sha512' }[body[3]]
  if (body[0] !== 4 || body[1] !== 0 || body[2] !== 1 || !algorithm) throw invalid()
  const hashed = 6 + body.readUInt16BE(4)
  if (hashed + 6 > body.length) throw invalid()
  const mpi = hashed + 4 + body.readUInt16BE(hashed)
  if (mpi + 2 >= body.length) throw invalid()
  const bytes = Math.ceil(body.readUInt16BE(mpi) / 8)
  const width = key.asymmetricKeyDetails.modulusLength / 8
  if (bytes > width || mpi + 2 + bytes !== body.length) throw invalid()
  const trailer = Buffer.from([4, 255, 0, 0, 0, 0])
  trailer.writeUInt32BE(hashed, 2)
  const rsa = Buffer.alloc(width)
  body.copy(rsa, width - bytes, mpi + 2)
  const verifier = createVerify(algorithm)
  verifier.update(index)
  verifier.update(body.subarray(0, hashed))
  verifier.update(trailer)
  if (!verifier.verify(key, rsa)) throw invalid()
}
