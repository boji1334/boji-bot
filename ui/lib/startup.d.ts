export function peekBootstrap(path: string): Record<string, any> | undefined;
export function takeBootstrap(path: string, signal?: AbortSignal): Promise<Record<string, any> | undefined>;
