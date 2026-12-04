import type { PluginClientContext } from "@getpaseo/plugin/client";
import { destroySideAskSession } from "./client/agent";
import { SideAskPanel } from "./client/side-ask-panel";
import { setSelectionDraft, takeAllActiveAgents } from "./client/store";
import { installSelectionTrigger } from "./client/web";
import { purgeAgentRpc } from "./shared/cleanup";

export default function contribute(client: PluginClientContext) {
  const removePanel = client.addWorkspacePanel({
    id: "side-ask",
    title: "划词问答",
    icon: "MessagesSquare",
    locations: ["explorer"],
    Component: SideAskPanel,
  });

  const removeCommand = client.addCommandCenterItem({
    id: "open-side-ask",
    title: "划词问答：在右侧打开",
    icon: "MessagesSquare",
    keywords: ["side", "ask", "quote", "划词", "侧边", "问答"],
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("side-ask", { location: "explorer" });
    },
  });

  const stopTrigger = installSelectionTrigger((selection) => {
    setSelectionDraft(selection);
    client.openPanel("side-ask", {
      workspaceId: selection.workspaceId,
      location: "explorer",
    });
  });

  return () => {
    stopTrigger();
    removeCommand();
    removePanel();
    // 插件停用或重载时，清理残留的临时对话
    const purge = (input: { agentId: string }) => client.rpc(purgeAgentRpc, input);
    for (const agentId of takeAllActiveAgents()) {
      void destroySideAskSession(client.paseo, purge, agentId);
    }
  };
}
