import type { DistillFiles } from './types.js';
/** A directory catalog, never an authority for file existence or safe paths. */
export declare class DistillFilesCatalog {
    private readonly home;
    private readonly configured;
    private readonly discover;
    private readonly warning;
    private readonly directories;
    constructor(home: () => Promise<string>, configured: string, discover: () => Promise<readonly {
        directory: string;
        protectedHome: string;
    }[]>, warning: (error: unknown) => void);
    private registry;
    remember(directory: string, protectedHome?: string): Promise<void>;
    list(): Promise<DistillFiles>;
}
