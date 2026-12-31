// Open one of the toolbar's tools from elsewhere (Cmd/Ctrl+K). The Toolbar
// owns the tools' windows and listens for this.
export const OPEN_TOOL_EVENT = 'nexum:open-tool';
export type ToolId = 'whchart' | 'kills' | 'jumpplanner' | 'dscan' | 'fleet' | 'replay';

export function openTool(id: ToolId): void {
  window.dispatchEvent(new CustomEvent<ToolId>(OPEN_TOOL_EVENT, { detail: id }));
}

// Open the connection key (MapCanvas owns it, beside the zoom controls).
export const OPEN_MAP_KEY_EVENT = 'nexum:open-map-key';

export function openMapKey(): void {
  window.dispatchEvent(new Event(OPEN_MAP_KEY_EVENT));
}
