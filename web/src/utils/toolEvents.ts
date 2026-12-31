// Open one of the toolbar's tools from elsewhere (Cmd/Ctrl+K). The Toolbar
// owns the tools' windows and listens for this.
export const OPEN_TOOL_EVENT = 'nexum:open-tool';
export type ToolId = 'whchart' | 'kills' | 'jumpplanner' | 'dscan' | 'fleet' | 'replay';

export function openTool(id: ToolId): void {
  window.dispatchEvent(new CustomEvent<ToolId>(OPEN_TOOL_EVENT, { detail: id }));
}
