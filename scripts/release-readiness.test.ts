import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { checkReleaseReadiness } from "../lib/release-readiness";

test("release check rejects missing/incorrect migration and denied revision access without writing business data", async () => {
  for (const mode of ["missing", "wrong-version", "denied", "ready"]) {
    const calls: string[] = [];
    const client = createClient("https://database.invalid", "test-server-key", {
      auth: { persistSession: false }, global: { fetch: async (input, init) => {
        const request = new Request(input, init), url = new URL(request.url);
        assert.equal(url.hostname, "database.invalid", "never contact a live database");
        assert.ok(url.pathname.startsWith("/rest/v1/rpc/"));
        calls.push(url.pathname);
        if (url.pathname.endsWith("/archana_audit_version")) {
          if (mode === "missing") return Response.json({ code: "PGRST202", message: "missing" }, { status: 404 });
          return Response.json(mode === "wrong-version" ? 99 : 1);
        }
        assert.ok(url.pathname.endsWith("/archana_workspace_revision"));
        assert.deepEqual(await request.json(), { p_workspace_id: "00000000-0000-0000-0000-000000000000" });
        if (mode === "denied") return Response.json({ code: "42501", message: "denied" }, { status: 403 });
        return Response.json("0");
      } },
    });
    if (mode === "ready") assert.deepEqual(await checkReleaseReadiness(client), { ready: true, databaseVersion: 1 });
    else await assert.rejects(checkReleaseReadiness(client), /Rilis ditahan/);
    assert.equal(calls.length, ["missing", "wrong-version"].includes(mode) ? 1 : 2);
  }
});
