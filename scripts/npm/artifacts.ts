import { createHash } from 'node:crypto'
import { copyFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { repositoryRoot } from '../release/project.ts'

export function nativeTarballPaths(
  directory: string,
  version: string,
  target: string,
) {
  return {
    rootTarball: join(directory, `gdfmt-${version}.tgz`),
    nativeTarball: join(directory, `gdfmt-${target}-${version}.tgz`),
  }
}

export async function sha512File(path: string): Promise<string> {
  return createHash('sha512')
    .update(await readFile(path))
    .digest('hex')
}

export async function copyPackageLicenses(directory: string): Promise<void> {
  for (const name of ['LICENSE', 'LICENSE-THIRD-PARTY'])
    await copyFile(join(repositoryRoot, name), join(directory, name))
}
