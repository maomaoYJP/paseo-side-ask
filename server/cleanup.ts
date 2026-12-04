import type { RpcInput } from "@getpaseo/plugin";
import { readdir, readFile, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { purgeAgentRpc } from "../shared/cleanup";

const SAFE_ID = /^[a-zA-Z0-9_-]+$/;
const EPHEMERAL_LABEL_KEY = "side-ask";
const EPHEMERAL_LABEL_VALUE = "ephemeral";

function getPaseoHome(): string {
  return process.env.PASEO_HOME?.trim() || path.join(os.homedir(), ".paseo");
}

/**
 * 删除 ~/.paseo/agents/<workspace>/<agentId>.json 中由本插件创建的临时对话记录。
 * 删除前会校验 JSON 里的 labels 标记，确保绝不误删普通对话。
 */
export async function purgeAgent({ agentId }: RpcInput<typeof purgeAgentRpc>) {
  if (!SAFE_ID.test(agentId)) {
    return { removed: false };
  }

  const agentsDir = path.join(getPaseoHome(), "agents");
  let entries;
  try {
    entries = await readdir(agentsDir, { withFileTypes: true });
  } catch {
    return { removed: false };
  }

  const fileName = `${agentId}.json`;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const filePath = path.join(agentsDir, entry.name, fileName);
    try {
      const raw = await readFile(filePath, "utf8");
      const data = JSON.parse(raw) as { labels?: Record<string, unknown> };
      if (data.labels?.[EPHEMERAL_LABEL_KEY] !== EPHEMERAL_LABEL_VALUE) {
        return { removed: false };
      }
      await unlink(filePath);
      return { removed: true };
    } catch {
      // 文件不在此目录或已被删除，继续检查下一个目录
    }
  }

  return { removed: false };
}
