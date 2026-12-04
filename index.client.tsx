import type { PluginClientContext } from "@getpaseo/plugin/client";
import { destroySideAskSession } from "./client/agent";
import { messages } from "./client/i18n";
import { SideAskPanel } from "./client/side-ask-panel";
import { setSelectionDraft, takeAllActiveAgents } from "./client/store";
import { installSelectionTrigger } from "./client/web";
import { purgeAgentRpc } from "./shared/cleanup";

export default function contribute(client: PluginClientContext) {
  const removePanel = client.addWorkspacePanel({
    id: "side-ask",
    title: messages.message("panelTitle"),
    icon: "MessagesSquare",
    locations: ["explorer"],
    Component: SideAskPanel,
  });

  const removeCommand = client.addCommandCenterItem({
    id: "open-side-ask",
    title: messages.message("commandTitle"),
    icon: "MessagesSquare",
    keywords: ["side", "ask", "quote", "explain", "划词", "侧边", "问答"],
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("side-ask", { location: "explorer" });
    },
  });

  const stopTrigger = installSelectionTrigger(
    (selection) => {
      setSelectionDraft(selection);
      client.openPanel("side-ask", {
        workspaceId: selection.workspaceId,
        location: "explorer",
      });
    },
    () => client.i18n.t(messages, "askButton"),
  );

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
