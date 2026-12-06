import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SafeStorage } from 'electron';
import { AppError, hasErrno } from './errors';

type Mode = { storage: Pick<SafeStorage, 'isEncryptionAvailable' | 'getSelectedStorageBackend' | 'encryptString' | 'decryptString'> } | { test: 'ephemeral' | 'keyfile' };

async function readOrCreate(file: string, encode: () => Buffer): Promise<Buffer> {
  try { return await readFile(file); }
  catch (err) { if (!hasErrno(err, 'ENOENT')) throw err; }

  // Publish only a complete key. A competing opener always reads the winning inode.
  const temporary = `${file}.${randomUUID()}`;
  const bytes = encode();
  await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
  try {
    await link(temporary, file);
    return bytes;
  } catch (err) {
    if (!hasErrno(err, 'EEXIST')) throw err;
    return await readFile(file);
  } finally {
    await unlink(temporary).catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; });
  }
}

export class SecretVault {
  private constructor(private key: Buffer | undefined) {}

  static async open(local: string, mode: Mode): Promise<SecretVault> {
    let key: Buffer;
    if ('test' in mode) {
      if (process.versions.electron || process.env.NODE_ENV !== 'test') {
        throw new AppError('E_KEYCHAIN', 'Test vault requires a standalone Node test process');
      }
      if (mode.test === 'ephemeral') return new SecretVault(randomBytes(32));
      await mkdir(local, { recursive: true, mode: 0o700 });
      key = await readOrCreate(join(local, 'test.key'), () => randomBytes(32));
    } else {
      const { storage } = mode;
      if (!storage.isEncryptionAvailable() ||
          (process.platform === 'linux' && storage.getSelectedStorageBackend() === 'basic_text')) {
        throw new AppError('E_KEYCHAIN', 'OS credential storage is unavailable');
      }
      await mkdir(local, { recursive: true, mode: 0o700 });
      const wrapped = await readOrCreate(join(local, 'vault.key'), () =>
        storage.encryptString(randomBytes(32).toString('base64')));
      key = Buffer.from(storage.decryptString(wrapped), 'base64');
    }
    if (key.length !== 32) throw new AppError('E_VAULT_KEY', 'Invalid vault key');
    return new SecretVault(key);
  }

  private activeKey(): Buffer {
    if (!this.key) throw new AppError('E_VAULT_CLOSED', 'Vault is closed');
    return this.key;
  }

  encrypt(text: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.activeKey(), iv);
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return 'ORKLSEC2:' + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }

  decrypt(envelope: string): string {
    if (envelope.startsWith('ORKLSEC1:')) throw new AppError('E_SECRET_DECRYPT', 'Legacy ciphertext requires the original host credential store');
    if (!envelope.startsWith('ORKLSEC2:')) throw new AppError('E_VAULT_FORMAT', 'Unknown ciphertext format');
    const bytes = Buffer.from(envelope.slice(9), 'base64');
    if (bytes.length < 28) throw new AppError('E_VAULT_FORMAT', 'Incomplete ciphertext');
    const key = this.activeKey();
    try {
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
    } catch { throw new AppError('E_SECRET_DECRYPT', 'Ciphertext could not be authenticated'); }
  }

  dispose(): void {
    this.key?.fill(0);
    this.key = undefined;
  }
}
