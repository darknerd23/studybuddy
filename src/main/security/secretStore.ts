/**
 * 密钥存储抽象：生产环境使用 Windows DPAPI（Electron safeStorage），
 * 测试环境使用可替换实现，业务层不感知底层细节。
 */
export interface SecretStore {
  /** 加密明文并返回可入库的字符串 */
  encrypt(plain: string): string
  /** 解密入库字符串；失败时抛出错误 */
  decrypt(enc: string): string
  /** 当前环境是否具备系统级加密能力 */
  available(): boolean
  /** 实现名称，写入日志便于排查 */
  readonly kind: string
}

/** 仅用于自动化测试：可逆编码，不具备安全性 */
export class Base64TestSecretStore implements SecretStore {
  readonly kind = 'test-base64'

  encrypt(plain: string): string {
    return 'test:' + Buffer.from(plain, 'utf8').toString('base64')
  }

  decrypt(enc: string): string {
    if (!enc.startsWith('test:')) throw new Error('密钥格式无效')
    return Buffer.from(enc.slice(5), 'base64').toString('utf8')
  }

  available(): boolean {
    return true
  }
}