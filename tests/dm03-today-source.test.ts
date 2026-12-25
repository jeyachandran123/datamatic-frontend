// DM-03: replies are classified into fixed outcomes; a 200 that fails its schema is
// malformed and never shown; the generated client asks only for the contract's paths.
import { afterEach, describe, expect, it, vi } from "vitest";
import { classify, createPreviewSource } from "@/lib/today/source";
import { evidenceSchema, todaySchema } from "@/lib/today/schemas";
import { evidenceReply, todayReply } from "./support/today-sample";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

afterEach(() => vi.unstubAllGlobals());

describe("classify", () => {
  const signal = new AbortController().signal;
  const call = (response: Response, data?: unknown) => () => Promise.resolve({ data, response });

  it("accepts a reply that matches the contract", async () => {
    const id = "0123456789abcdef0123456789abcdef";
    const out = await classify(call(json(200, {}, { "x-request-id": id }), todayReply()), todaySchema, signal);
    expect(out).toMatchObject({ kind: "ok", requestId: id });
  });

  it("treats a 200 that fails the schema as malformed", async () => {
    const broken = { ...todayReply(), performance: { net_sales: { amount: 12480 } } };
    expect(await classify(call(json(200, {}), broken), todaySchema, signal)).toEqual({ kind: "malformed" });
    const floaty = todayReply();
    (floaty.performance!.net_sales.value as { amount: unknown }).amount = 12480.0;
    expect(await classify(call(json(200, {}), floaty), todaySchema, signal)).toEqual({ kind: "malformed" });
    expect(await classify(call(json(200, {}), "<html>"), evidenceSchema, signal)).toEqual({ kind: "malformed" });
  });

  it("maps statuses to fixed outcomes and never passes server text on", async () => {
    const body = { status: "error", code: "x", message: "secret upstream detail", request_id: null };
    expect(await classify(call(json(403, body), body), todaySchema, signal)).toEqual({ kind: "denied" });
    expect(await classify(call(json(409, body), body), todaySchema, signal)).toEqual({ kind: "mismatch" });
    expect(await classify(call(json(404, body), body), todaySchema, signal)).toEqual({ kind: "not_found" });
    expect(await classify(call(json(422, body), body), todaySchema, signal)).toEqual({ kind: "not_found" });
    expect(await classify(call(json(503, body), body), todaySchema, signal)).toEqual({ kind: "unavailable" });
    expect(await classify(call(json(504, body), body), todaySchema, signal)).toEqual({ kind: "unavailable" });
  });

  it("tells offline from unavailable, and aborted from both", async () => {
    const fail = () => Promise.reject(new TypeError("Failed to fetch"));
    vi.stubGlobal("navigator", { onLine: false });
    expect(await classify(fail, todaySchema, signal)).toEqual({ kind: "offline" });
    vi.stubGlobal("navigator", { onLine: true });
    expect(await classify(fail, todaySchema, signal)).toEqual({ kind: "unavailable" });
    const aborted = new AbortController();
    aborted.abort();
    expect(await classify(fail, todaySchema, aborted.signal)).toEqual({ kind: "aborted" });
    expect(await classify(() => Promise.reject(new SyntaxError("bad json")), todaySchema, signal)).toEqual({ kind: "malformed" });
  });
});

describe("the generated preview client", () => {
  it("calls only the contract's same-origin paths, with no-store", async () => {
    const seen: { url: string; cache: string }[] = [];
    const t = todayReply("outlet-a");
    const fetcher = (async (input: Request) => {
      seen.push({ url: input.url, cache: input.cache });
      const path = new URL(input.url).pathname;
      if (path.endsWith("/evidence")) return json(200, evidenceReply(t, "metric:net_sales"));
      return json(200, t);
    }) as unknown as typeof fetch;
    const source = createPreviewSource({ baseUrl: "http://127.0.0.1:1", fetch: fetcher });
    const signal = new AbortController().signal;
    expect((await source.today("outlet-a", signal)).kind).toBe("ok");
    expect((await source.evidence({ outletId: "outlet-a", tradingDate: "2027-01-18", snapshotId: "snap-outlet-a-20270118-r1", subject: "metric:net_sales" }, signal)).kind).toBe("ok");
    expect(seen.map((s) => s.url)).toEqual([
      "http://127.0.0.1:1/api/v1/preview/today?outlet_id=outlet-a",
      "http://127.0.0.1:1/api/v1/preview/today/evidence?outlet_id=outlet-a&trading_date=2027-01-18&snapshot_id=snap-outlet-a-20270118-r1&subject=metric%3Anet_sales",
    ]);
    expect(seen.every((s) => s.cache === "no-store")).toBe(true);
  });
});
