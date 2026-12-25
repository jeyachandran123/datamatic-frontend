// Types for scripts/smoke/processes.mjs, so TypeScript tests can import it under `strict`.
export interface NetstatRow { local: string; foreign: string; state: string; pid: number; lport: number }
export const isWindows: boolean;
export function sleep(ms: number): Promise<void>;
export function portIsFree(port: number): Promise<boolean>;
export function freePort(taken: Set<number>): Promise<number>;
export function parseNetstat(text: string): NetstatRow[];
export function netstatRows(): NetstatRow[] | null;
export function listeningPorts(): Set<number>;
export function classifyOutbound(rows: NetstatRow[], port: number): { outbound: string[]; inProcess: string[] };
export function startSampler(ports: Record<string, () => number>, intervalMs?: number): { available: boolean; stop(): Promise<Record<string, { outbound: Set<string>; inProcess: Set<string> }>> };
export function killTree(pid: number | undefined): void;
export function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs: number, label: string): Promise<number>;
export function sanitise(text: string, home?: string, user?: string): string;
