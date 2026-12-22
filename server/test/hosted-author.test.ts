// Hosted author mode, end to end: the built server over MCP stdio, with no browser.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/server/server/src/index.js");
const TOKEN = "session-token";

interface Received {
  method: string;
  url: string;
  authorization?: string;
  body: string;
}

test("hosted author mode records and shares a walkthrough with no viewer", { timeout: 30_000 }, async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "pair-author-"));
  writeFileSync(path.join(root, "a.py"), "def f():\n    return 1\n");
  execFileSync("git", ["init", "-q"], { cwd: root });

  const received: Received[] = [];
  const service = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      received.push({ method: req.method!, url: req.url!, authorization: req.headers.authorization, body });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ url: "https://service.test/walkthrough/1" }));
    });
  });
  await new Promise<void>((r) => service.listen(0, "127.0.0.1", r));
  t.after(() => (service.closeAllConnections(), service.close()));
  const base = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;

  const client = new Client({ name: "test", version: "0" });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [SERVER, "--root", root, "--port", "17420"],
      stderr: "ignore",
      env: {
        PATH: process.env.PATH!,
        HOME: root,
        PAIR_HOSTED: "1",
        PAIR_AUTHOR: "1",
        PAIR_HOST: "127.0.0.1",
        PAIR_TOKEN: TOKEN,
        PAIR_SHA: "0123456789012345678901234567890123456789",
        PAIR_REGISTRY_URL: `${base}/session`,
        PAIR_SHARE_URL: `${base}/script`,
        PAIR_SERVICE_TOKEN: "service-token",
      },
    }),
  );
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { isError: !!r.isError, text: r.content[0].text };
  };

  const presented = await call("present_walkthrough", {
    title: "What changed",
    segments: [{ narration: "This function returns one.", actions: [{ do: "highlight", path: "a.py", symbol: "f" }] }],
  });
  assert.equal(presented.isError, false, presented.text);
  assert.match(presented.text, /^Recorded "What changed"/);

  const shared = await call("share_walkthrough", {});
  assert.equal(shared.isError, false, shared.text);
  const post = received.find((r) => r.method === "POST" && r.url === "/script");
  assert.ok(post, "the script reached the share endpoint");
  assert.equal(post.authorization, "Bearer service-token");
  const script = JSON.parse(post.body);
  assert.equal(script.title, "What changed");
  assert.equal(script.source.commit, "0123456789012345678901234567890123456789");

  // The UI answers only the proxy, and a viewer cannot repoint the speech endpoint.
  const ui = "http://127.0.0.1:17420";
  assert.equal((await fetch(`${ui}/`)).status, 403);
  const authorization = `Bearer ${TOKEN}`;
  const settings = await fetch(`${ui}/api/tts/remote/settings`, { method: "POST", headers: { authorization }, body: JSON.stringify({ host: "http://10.0.0.1" }) });
  assert.equal(settings.status, 403);
});
