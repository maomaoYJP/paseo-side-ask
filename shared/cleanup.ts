import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * 清理本插件创建的临时后台对话文件（在 agent.archive() 之后调用）。
 * 仅允许删除带有 labels["side-ask"] === "ephemeral" 标记的临时记录。
 */
export const purgeAgentRpc = defineRpc({
  name: "agent.purge",
  input: z.object({ agentId: z.string().min(1) }),
  output: z.object({ removed: z.boolean() }),
});
