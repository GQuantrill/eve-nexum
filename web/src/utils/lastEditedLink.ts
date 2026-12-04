// The link this pilot last created or moved an end of: what the first
// Shift + double-click on a system side locks. Kept apart from the store so
// the store can note it without an import loop.
let last: string | null = null;
export const noteLinkEdited = (id: string): void => { last = id; };
export const lastEditedLink = (): string | null => last;
