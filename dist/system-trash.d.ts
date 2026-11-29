import { type BigIntStats } from 'node:fs';
/** Implementations must move on the same volume, never copy or erase the source.
 * recheck runs after preparation, immediately before the native mutation. */
export interface SystemTrash {
    move(source: string, identity: BigIntStats, recheck: () => Promise<void>): Promise<void>;
}
export declare function requireSameDevice(source: Pick<BigIntStats, 'dev'>, destination: Pick<BigIntStats, 'dev'>): void;
/** HRESULT is a signed 32-bit LONG, including when a test supplies uint32. */
export declare const hresultSucceeded: (result: number) => boolean;
/** Read-only seam. No implementation of this interface can authorize a move. */
export interface WindowsTrashPreflight {
    volumePath(source: string): string;
    driveType(volume: string): number;
    inspectBin(path: string): Promise<{
        canonical: boolean;
        identity: BigIntStats;
    }>;
    queryBin(volume: string): number;
}
/** Native bindings are lazy; unsupported platforms never load an FFI library. */
export declare class NativeSystemTrash implements SystemTrash {
    private readonly platform;
    private readonly userHome;
    private readonly windowsPreflight;
    constructor(platform?: NodeJS.Platform, userHome?: () => string, windowsPreflight?: () => Promise<WindowsTrashPreflight>);
    move(source: string, identity: BigIntStats, recheck: () => Promise<void>): Promise<void>;
}
