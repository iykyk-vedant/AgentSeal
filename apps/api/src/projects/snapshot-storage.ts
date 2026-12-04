import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';

export interface SnapshotStorage {
  write(id: string, plaintext: Buffer): Promise<{ location: string; ciphertextSha256: string }>;
  read(id: string, location: string): Promise<{ plaintext: Buffer; ciphertextSha256: string }>;
  remove(id: string, location: string): Promise<void>;
}

const magic = Buffer.from('ASNP1');
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const fileNameFor = (id: string) => `${id}.asnp`;

export function createEncryptedSnapshotStorage(options: { directory: string; key: Buffer }): SnapshotStorage {
  if (options.key.length !== 32) throw new Error('Snapshot storage encryption key must be 32 bytes.');
  const directory = resolve(options.directory);
  const key = Buffer.from(options.key);
  function resolveLocation(id: string, location: string): string {
    if (!/^[0-9a-f-]{36}$/i.test(id) || location !== fileNameFor(id) || basename(location) !== location) {
      throw new Error('Invalid snapshot storage location.');
    }
    const path = resolve(directory, location);
    if (!path.startsWith(`${directory}${sep}`)) throw new Error('Snapshot storage path escaped its root.');
    return path;
  }

  return {
    async write(id, plaintext) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const location = fileNameFor(id);
      const path = resolveLocation(id, location);
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(`agentseal:snapshot:v1:${id}`));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const encoded = Buffer.concat([magic, iv, cipher.getAuthTag(), ciphertext]);
      const temporary = resolve(directory, `${id}.${randomBytes(8).toString('hex')}.tmp`);
      try {
        await writeFile(temporary, encoded, { flag: 'wx', mode: 0o600 });
        await rename(temporary, path);
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
      return { location, ciphertextSha256: sha256(encoded) };
    },
    async read(id, location) {
      const path = resolveLocation(id, location);
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('Snapshot storage object is not a regular file.');
      const encoded = await readFile(path);
      if (encoded.length < magic.length + 12 + 16 || !encoded.subarray(0, magic.length).equals(magic)) throw new Error('Snapshot ciphertext format is invalid.');
      const iv = encoded.subarray(magic.length, magic.length + 12);
      const tag = encoded.subarray(magic.length + 12, magic.length + 28);
      const ciphertext = encoded.subarray(magic.length + 28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(Buffer.from(`agentseal:snapshot:v1:${id}`));
      decipher.setAuthTag(tag);
      return { plaintext: Buffer.concat([decipher.update(ciphertext), decipher.final()]), ciphertextSha256: sha256(encoded) };
    },
    async remove(id, location) {
      const path = resolveLocation(id, location);
      await unlink(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    },
  };
}
