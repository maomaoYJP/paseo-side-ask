import type { PluginServerContext } from "@getpaseo/plugin/server";
import { purgeAgent } from "./server/cleanup";
import { purgeAgentRpc } from "./shared/cleanup";

export default function contribute(server: PluginServerContext) {
  server.handle(purgeAgentRpc, purgeAgent);
  return () => {};
}
