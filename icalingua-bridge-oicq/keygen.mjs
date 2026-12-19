import { generateKeyPairSync } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export function generateEd25519KeyPair() {
    const { privateKey } = generateKeyPairSync('ed25519')
    // JWK 的 d/x 字段对应 Ed25519 原始 32 字节私钥种子与公钥，与 @noble/ed25519 期望的 hex 格式一致
    const { d, x } = privateKey.export({ format: 'jwk' })
    return {
        privateKey: Buffer.from(d, 'base64url').toString('hex'),
        pubKey: Buffer.from(x, 'base64url').toString('hex'),
    }
}

const isMain =
    Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
    const { privateKey, pubKey } = generateEd25519KeyPair()
    console.log('# Bridge config.yaml')
    console.log(`pubKey: ${pubKey}`)
    console.log()
    console.log('# Client config.yaml')
    console.log(`privateKey: ${privateKey}`)
}
