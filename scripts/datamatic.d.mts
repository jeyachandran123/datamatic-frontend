// Types for scripts/datamatic.mjs, so TypeScript tests can import it under `strict`.
export interface WorkspaceState { files: number; fingerprint: string; verified: true }
export interface ContractSpec { contract: string; generated: string; file: string; sync: string }
export const CONTRACTS: { api: ContractSpec; preview: ContractSpec };
export const PREVIEW_DIST: ".next-preview";
/** A path in its on-disk spelling (drive letter and folder case), for one module identity per file. */
export function canonicalPath(p: string): string;
export function isPrivate(rel: string): boolean;
export function collect(root?: string): Record<string, string>;
export function fingerprint(files: Record<string, string>): string;
export function syncWorkspace(ws: string, root?: string): WorkspaceState;
export function verifyWorkspace(ws: string, root?: string): WorkspaceState;
export function scrubbedEnv(ws: string, options?: { guard?: boolean; allowPorts?: number[] }): Record<string, string>;
export function harnessCommand(backendRoot: string, backendWorkspace: string, port: number): { cmd: string; args: string[] };
export function previewServerEnv(ws: string, harnessPort: number): Record<string, string>;
/** `preview` resolves when its servers stop; every other command returns at once. */
export function main(argv?: string[]): number | Promise<number>;
