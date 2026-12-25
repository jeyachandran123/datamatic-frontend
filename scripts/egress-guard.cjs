// Network guard for Datamatic's local builds, tests and smoke runs.
//
// Loaded with `--require` through NODE_OPTIONS, so Next.js build and server workers
// inherit it. Every TCP connection and DNS lookup is checked: only loopback ports
// listed in DATAMATIC_ALLOW_PORTS may be reached. Everything else is refused before
// any packet is sent, and recorded (kind, loopback or external, port, verdict; never
// a payload) to DATAMATIC_GUARD_LOG when that is set. A refused attempt is still an
// attempt. Local IPC pipes and Unix sockets are not network traffic and pass.
"use strict";

const net = require("node:net");
const dns = require("node:dns");
const fs = require("node:fs");

const LOG = process.env.DATAMATIC_GUARD_LOG;
const ALLOW = new Set(
  (process.env.DATAMATIC_ALLOW_PORTS || "").split(",").filter(Boolean).map(Number),
);
const isLoopback = (host) =>
  !host || host === "localhost" || host === "::1" || host === "::ffff:127.0.0.1" || /^127\./.test(host);

function record(entry) {
  if (!LOG) return;
  try {
    fs.appendFileSync(LOG, JSON.stringify({ pid: process.pid, ...entry }) + "\n");
  } catch {
    // Recording must never change behaviour.
  }
}

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  let options = args[0];
  if (Array.isArray(options)) options = options[0];
  let port;
  let host;
  if (options && typeof options === "object") {
    if (options.path) return realConnect.apply(this, args);
    port = options.port;
    host = options.host;
  } else if (typeof options === "string" && Number.isNaN(Number(options))) {
    return realConnect.apply(this, args);
  } else {
    port = options;
    host = typeof args[1] === "string" ? args[1] : undefined;
  }
  port = Number(port);
  const target = isLoopback(host) ? "loopback" : "external";
  if (target === "external" || !ALLOW.has(port)) {
    record({ kind: "connect", target, port: target === "loopback" ? port : null, verdict: "refused" });
    const error = Object.assign(new Error(`egress guard: ${target} connection refused`), {
      code: "ECONNREFUSED",
    });
    process.nextTick(() => this.destroy(error));
    return this;
  }
  record({ kind: "connect", target, port, verdict: "allowed" });
  return realConnect.apply(this, args);
};

function guardLookup(real) {
  return function guardedLookup(host, ...rest) {
    if (!isLoopback(host) && !net.isIP(host)) {
      record({ kind: "dns", target: "external", port: null, verdict: "refused" });
      const error = Object.assign(new Error("egress guard: DNS lookup refused"), { code: "ENOTFOUND" });
      const callback = rest.find((a) => typeof a === "function");
      if (callback) return process.nextTick(() => callback(error));
      return Promise.reject(error);
    }
    return real.call(this, host, ...rest);
  };
}

dns.lookup = guardLookup(dns.lookup);
if (dns.promises) dns.promises.lookup = guardLookup(dns.promises.lookup);

// One line per guarded process, so "no attempts" can be told apart from "guard not loaded".
record({ kind: "loaded", target: "process", port: null, verdict: "guarded" });
