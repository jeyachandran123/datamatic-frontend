// Ports, owned processes and traffic sampling for the paired smoke test.
// Node standard library only. Only processes this run started are ever stopped.

import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { homedir, userInfo } from "node:os";

export const isWindows = process.platform === "win32";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** True when nothing listens on 127.0.0.1:port: checked by binding, never by connecting. */
export function portIsFree(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/** A fresh loopback port in 20000-39999 that nothing uses and this run has not taken. */
export async function freePort(taken) {
  const listening = listeningPorts();
  for (let i = 0; i < 200; i++) {
    const port = 20000 + Math.floor(Math.random() * 20000);
    if (taken.has(port) || listening.has(port)) continue;
    if (await portIsFree(port)) { taken.add(port); return port; }
  }
  throw new Error("no free loopback port");
}

export function parseNetstat(text) {
  return text.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).filter((c) => c[0] === "TCP" && c.length >= 5)
    .map(([, local, foreign, state, pid]) => ({ local, foreign, state, pid: Number(pid), lport: Number(local.split(":").pop()) }));
}

/** TCP table with owning PIDs (Windows `netstat -ano`); null where that is unavailable. */
export function netstatRows() {
  if (!isWindows) return null;
  return parseNetstat(execFileSync("netstat", ["-ano"], { encoding: "utf8", windowsHide: true }));
}
const netstatRowsAsync = () => new Promise((resolve) => {
  if (!isWindows) return resolve(null);
  execFile("netstat", ["-ano"], { encoding: "utf8", windowsHide: true }, (e, out) => resolve(e ? null : parseNetstat(out)));
});

export function listeningPorts() {
  const rows = netstatRows();
  return new Set(rows ? rows.filter((r) => r.state === "LISTENING").map((r) => r.lport) : []);
}

/**
 * Outbound connections of the process listening on `port`. Rows using the listening port
 * are inbound. A row whose remote end is another socket of the same process is an
 * in-process pair (on Windows, asyncio's self-pipe is a socketpair emulated over loopback
 * TCP), not traffic leaving the process.
 */
export function classifyOutbound(rows, port) {
  const pids = new Set(rows.filter((r) => r.state === "LISTENING" && r.lport === port).map((r) => r.pid));
  const outbound = [];
  const inProcess = [];
  for (const r of rows) {
    if (!pids.has(r.pid) || r.state === "LISTENING" || r.lport === port) continue;
    const ownEnds = new Set(rows.filter((x) => x.pid === r.pid).map((x) => x.local));
    if (ownEnds.has(r.foreign)) { inProcess.push(r.local); continue; }
    const host = r.foreign.replace(/:\d+$/, "");
    const loopback = /^127\.|^\[::1\]$/.test(host);
    outbound.push(loopback ? `loopback:${r.foreign.split(":").pop()}` : "EXTERNAL");
  }
  return { outbound, inProcess };
}

/** Samples outbound connections for named listening ports until stopped. */
export function startSampler(ports, intervalMs = 250) {
  const seen = Object.fromEntries(Object.keys(ports).map((k) => [k, { outbound: new Set(), inProcess: new Set() }]));
  let running = isWindows;
  const loop = (async () => {
    while (running) {
      const rows = await netstatRowsAsync();
      if (rows) {
        for (const [name, port] of Object.entries(ports)) {
          const { outbound, inProcess } = classifyOutbound(rows, port());
          outbound.forEach((o) => seen[name].outbound.add(o));
          inProcess.forEach((o) => seen[name].inProcess.add(o));
        }
      }
      await sleep(intervalMs);
    }
  })();
  return {
    available: isWindows,
    async stop() { running = false; await loop; return seen; },
  };
}

/** Stop a process this run started, with its children. */
export function killTree(pid) {
  if (!pid) return;
  try {
    if (isWindows) execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(-pid, "SIGTERM");
  } catch {
    try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
  }
}

export async function waitFor(predicate, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return Date.now() - start;
    await sleep(100);
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for ${label}`);
}

/** Replace the home directory and user name in text meant for evidence. */
export function sanitise(text, home = homedir(), user = safeUser()) {
  let out = String(text);
  for (const h of [home, home.replace(/\\/g, "/"), home.replace(/\\/g, "\\\\")]) {
    if (h && h.length > 3) out = out.split(h).join("<home>");
  }
  if (user && user.length > 2) out = out.replace(new RegExp(user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "<user>");
  return out;
}
function safeUser() {
  try { return userInfo().username; } catch { return process.env.USERNAME ?? process.env.USER ?? ""; }
}
