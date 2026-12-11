import { createStaticResource } from './createStaticResource';

// The corps / alliances this deployment is run for (CORP_ID / ALLIANCE_ID on
// the server). Empty on an open deployment. Public, so the landing page can
// read it before login; static for the life of the page. With them, the
// install's colour theme for the landing page (utils/themes.ts parseOrgTheme).
export interface OrgIds { corpIds: number[]; allianceIds: number[]; theme?: unknown }

const EMPTY: OrgIds = { corpIds: [], allianceIds: [], theme: null };
const { useResource } = createStaticResource<OrgIds>('/auth/org', EMPTY);

export const useOrgIds = useResource;
