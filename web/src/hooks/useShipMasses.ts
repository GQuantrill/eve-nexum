import { createStaticResource } from './createStaticResource';
import type { ShipMassTable } from '../utils/fitMass';

// Ship hull masses and mass-changing modules (CCP's data), for pasted fits in
// the roll planner and the fleet transit check. Loads when first used.
const { useResource } = createStaticResource<ShipMassTable>(
  '/api/wormholes/ship-masses', { ships: {}, mods: {}, aliases: {} });
export const useShipMasses = useResource;
