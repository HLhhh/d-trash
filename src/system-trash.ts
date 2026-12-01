import { constants, lstatSync, realpathSync, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open, type FileHandle } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, win32 } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isCanonicalPath } from './fs-retry.js'

/** Implementations must move on the same volume, never copy or erase the source.
 * recheck runs after preparation, before final synchronous checks/mutation. */
export interface SystemTrash {
  move(source: string, identity: BigIntStats, recheck: () => Promise<void>): Promise<void>
}
export function requireSameDevice(source: Pick<BigIntStats, 'dev'>, destination: Pick<BigIntStats, 'dev'>): void {
  if (source.dev !== destination.dev) throw Object.assign(new Error('System trash is on another volume; copying is not supported'), { code: 'EXDEV' })
}

/** HRESULT is a signed 32-bit LONG, including when a test supplies uint32. */
export const hresultSucceeded = (result: number): boolean => (result | 0) >= 0

/** Narrow native-test seams; production always uses open and randomUUID. */
export interface MacOSTrashOptions {
  openDirectory?: (path: string, flags: number) => Promise<FileHandle>
  randomUUID?: typeof randomUUID
}

function inspectMacDirectory(path: string): BigIntStats {
  const identity = lstatSync(path, { bigint: true })
  if (!identity.isDirectory() || identity.isSymbolicLink() || realpathSync(path) !== path) {
    throw new Error('Unsafe system trash directory path')
  }
  return identity
}

function requireDirectoryIdentity(actual: BigIntStats, expected: BigIntStats): void {
  if (!actual.isDirectory() || actual.dev !== expected.dev || actual.ino !== expected.ino) {
    throw new Error('System trash identity changed')
  }
}

/** Read-only seam. No implementation of this interface can authorize a move. */
export interface WindowsTrashPreflight {
  volumePath(source: string): string
  driveType(volume: string): number
  inspectBin(path: string): Promise<{ canonical: boolean; identity: BigIntStats }>
  queryBin(volume: string): number
}

async function nativeWindowsPreflight(): Promise<WindowsTrashPreflight> {
  const koffi = (await import('koffi')).default
  const kernel = koffi.load('kernel32.dll'), shell = koffi.load('shell32.dll')
  const volumePath = kernel.func('__stdcall', 'GetVolumePathNameW', 'int', ['str16', 'void*', 'uint'])
  const driveType = kernel.func('__stdcall', 'GetDriveTypeW', 'uint', ['str16'])
  // Preserve shellapi.h's Win32 pack(1), Win64 natural alignment.
  const struct = koffi.sizeof('void*') === 4 ? koffi.pack : koffi.struct
  const infoType = struct({ cbSize: 'uint', i64Size: 'int64', i64NumItems: 'int64' })
  const query = shell.func('__stdcall', 'SHQueryRecycleBinW', 'long', ['str16', koffi.inout(koffi.pointer(infoType))])
  return {
    volumePath(source) {
      const buffer = Buffer.alloc(520)
      if (!volumePath(source, buffer, 260)) throw new Error('Cannot determine source volume')
      return buffer.toString('utf16le').split('\0')[0]!
    },
    driveType: volume => driveType(volume),
    async inspectBin(path) { return { canonical: await isCanonicalPath(path), identity: await lstat(path, { bigint: true }) } },
    queryBin(volume) {
      return query(volume, { cbSize: koffi.sizeof(infoType), i64Size: 0, i64NumItems: 0 })
    },
  }
}

/** Native bindings are lazy; unsupported platforms never load an FFI library. */
export class NativeSystemTrash implements SystemTrash {
  constructor(private readonly platform: NodeJS.Platform = process.platform,
    private readonly userHome: () => string = homedir,
    private readonly windowsPreflight: () => Promise<WindowsTrashPreflight> = nativeWindowsPreflight,
    private readonly macOS: MacOSTrashOptions = {}) {}

  async move(source: string, identity: BigIntStats, recheck: () => Promise<void>): Promise<void> {
    if (this.platform !== 'darwin' && this.platform !== 'win32') throw new Error(`System trash is unsupported on ${this.platform}`)
    if (this.platform === 'win32') {
      // Keep the conservative path/volume gates, even while mutation is disabled.
      if (!/^[A-Za-z]:\\/.test(source) || /[\0*?]/.test(source) || source.length >= 260) throw new Error('System trash requires a local absolute Windows path below MAX_PATH')
      const api = await this.windowsPreflight()
      const volume = api.volumePath(source)
      if (api.driveType(volume) !== 3) throw new Error('System trash requires a fixed local volume')
      const bin = win32.join(volume, '$Recycle.Bin')
      const before = await api.inspectBin(bin)
      if (!before.canonical || !before.identity.isDirectory()) throw new Error('System recycle bin is unavailable')
      requireSameDevice(identity, before.identity)
      if (win32.parse(source).root.toLowerCase() !== volume.toLowerCase()) throw new Error('Mounted-volume aliases are not supported')
      if (!hresultSucceeded(api.queryBin(volume))) throw new Error('System recycle bin is unavailable on the source volume')
      const after = await api.inspectBin(bin)
      requireSameDevice(identity, after.identity)
      if (!after.canonical || !after.identity.isDirectory() || after.identity.ino !== before.identity.ino) throw new Error('System recycle bin path changed')
      // SetOperationFlags documents a recycle request, not source preservation
      // when recycling is impossible. Until that contract is proven, fail closed.
      // No COM interface is acquired, queued, or executed; no destructive fallback.
      throw Object.assign(new Error('Windows system trash is disabled: recycle-only failure semantics are not proven; source retained'), { code: 'ENOTSUP' })
    }
    const koffi = (await import('koffi')).default
    const home = this.userHome()
    const homeIdentity = inspectMacDirectory(home)
    const trash = join(home, '.Trash')
    await mkdir(trash, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
    const destination = inspectMacDirectory(trash)
    requireSameDevice(identity, destination)
    const name = `d-trash-${(this.macOS.randomUUID ?? randomUUID)()}`
    const lib = koffi.load('/usr/lib/libSystem.B.dylib')
    const failedRename = (api: string): never => {
      const errno = koffi.errno()
      throw Object.assign(new Error(`Move to system trash failed (${api} errno ${errno})`),
        { code: errno === 18 ? 'EXDEV' : 'ETRASH' })
    }
    // Pin the checked directory. A later parent rename/symlink replacement must
    // never redirect this operation into a different directory.
    let handle: FileHandle
    try {
      handle = await (this.macOS.openDirectory ?? open)(trash, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    } catch (error) {
      if (!['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      const rename = lib.func('int renamex_np(const char *from, const char *to, unsigned int flags)')
      const target = join(trash, name)
      await recheck()
      // Writable-but-unreadable Trash cannot be pinned with a directory fd.
      // All final checks and the exclusive atomic rename are synchronous: no
      // same-process await window. This is NOT dirfd protection or cross-process
      // strong consistency; another process can still replace a checked parent.
      requireDirectoryIdentity(inspectMacDirectory(home), homeIdentity)
      const current = inspectMacDirectory(trash)
      requireDirectoryIdentity(current, destination)
      requireSameDevice(identity, current)
      requireDirectoryIdentity(inspectMacDirectory(source), identity)
      if (rename(source, target, 0x4) !== 0) failedRename('renamex_np')
      return
    }
    try {
      const held = await handle.stat({ bigint: true })
      requireDirectoryIdentity(held, destination)
      requireSameDevice(identity, held)
      const rename = lib.func('int renameatx_np(int fromfd, const char *from, int tofd, const char *to, unsigned int flags)')
      await recheck()
      // Darwin AT_FDCWD=-2; RENAME_EXCL=0x4 atomically rejects collisions.
      // The target is a basename relative to the held fd, never a path via .Trash.
      if (rename(-2, source, handle.fd, name, 0x4) !== 0) failedRename('renameatx_np')
    } finally { await handle.close() }
  }
}
