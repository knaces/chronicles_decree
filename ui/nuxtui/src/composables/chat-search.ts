// Search a chat: opens its Search panel, or the window that panel is in, and
// puts the cursor in the field.
import { useChatPanelToggle } from '@/components/chat/chat-panel-drawer';
import { useChatWorkspaceStore } from '@/stores';
import { useChatWorkspacePanels } from './chatWorkspace';

const SEARCH_SURFACE = 'chat.search';

export function useChatSearch(): (chatId: string, query?: string) => void {
  const workspace = useChatWorkspaceStore();
  const panels = useChatWorkspacePanels();
  const { showPanel } = useChatPanelToggle();
  return (chatId, query = '') => {
    if (!chatId) return;
    showPanel(chatId, SEARCH_SURFACE);
    if (workspace.panelSurfacePopped(chatId, SEARCH_SURFACE)) {
      panels.focusPanel(chatId, workspace.panelsFor(chatId).left.active === SEARCH_SURFACE ? 'left' : 'right');
      return;
    }
    workspace.askSearch(chatId, query);
  };
}
