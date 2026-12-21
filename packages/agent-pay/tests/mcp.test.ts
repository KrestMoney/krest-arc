import { describe, expect, it } from "vitest";
import { handleRpcMessage } from "../src/mcp.js";

describe("krest-mcp stdio JSON-RPC server", () => {
  it("handles initialize and tools/list", async () => {
    const init = await handleRpcMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    });
    expect(init?.result).toMatchObject({
      protocolVersion: "2024-11-05",
      serverInfo: { name: "krest-mcp" },
    });

    const list = await handleRpcMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    const tools = (list?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toEqual([
      "krest_treasury_status",
      "krest_oracle_prices",
      "krest_x402_pay",
      "krest_recent_receipts",
    ]);
  });

  it("ignores notifications and returns -32601 for unknown methods", async () => {
    const notif = await handleRpcMessage({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notif).toBeNull();

    const unknown = await handleRpcMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "does/not/exist",
    });
    expect((unknown?.error as { code: number }).code).toBe(-32601);
  });

  it("returns structured tool error for unknown tool name", async () => {
    const res = await handleRpcMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "bad_tool", arguments: {} },
    });
    const result = res?.result as { isError: boolean };
    expect(result.isError).toBe(true);
  });
});
