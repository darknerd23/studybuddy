import { safeStorage } from 'electron'
import type { SecretStore } from './secretStore'

/** Windows DPAPI 加密实现（Electron safeStorage 在 Windows 上即调用 DPAPI） */
export class DpapiSecretStore implements SecretStore {
  readonly kind = 'windows-dpapi'

  available(): boolean {
    try {
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  encrypt(plain: string): string {
    if (!this.available()) throw new Error('当前系统不支持安全加密存储')
    return 'dpapi:' + safeStorage.encryptString(plain).toString('base64')
  }

  decrypt(enc: string): string {
    if (!enc.startsWith('dpapi:')) throw new Error('密钥格式无效')
    if (!this.available()) throw new Error('当前系统不支持安全解密')
    return safeStorage.decryptString(Buffer.from(enc.slice(6), 'base64'))
  }
}