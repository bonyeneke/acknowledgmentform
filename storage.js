import {rm,mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

export class Conflict extends Error {}

// Local storage is used only by integration tests.
export function testStorage(directory) {
  let pending = Promise.resolve();
  const pathFor = (key) => resolve(directory, ...key.split('/'));
  const read = async (key) => {
    try {
      const record = JSON.parse(await readFile(pathFor(key), 'utf8'));
      return {bytes: Buffer.from(record.bytes, 'base64'), revision: record.revision};
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  };
  return {
    read,
    write(key, bytes, revision, cleanup) {
      const operation = pending.then(async () => {
        const existing = await read(key);
        if ((existing?.revision || null) !== revision) throw new Conflict('The record changed. Reload and try again.');
        const path = pathFor(key);
        const temporary = path + '.tmp';
        const next = randomUUID();
        await mkdir(dirname(path), {recursive: true});
        await writeFile(temporary, JSON.stringify({revision: next, bytes: Buffer.from(bytes).toString('base64')}));
        await rename(temporary, path);
        if(cleanup)for(const k of [...cleanup.keys,...cleanup.prefixes])await rm(pathFor(k),{recursive:true,force:true});
        return next;
      });
      pending = operation.catch(() => {});
      return operation;
    }
  };
}
