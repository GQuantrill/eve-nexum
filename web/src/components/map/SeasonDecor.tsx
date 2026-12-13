import { memo } from 'react';
import { useActiveSeason } from '../../utils/seasonal';
import { SnowCap } from './SnowCap';
import { Cobweb } from './Cobweb';

// The season's decoration on a system or card (utils/seasonal.ts): snow on
// top at Christmas, a cobweb in a corner at Halloween, nothing otherwise.
export const SeasonDecor = memo(function SeasonDecor({ id }: { id: string }) {
  const season = useActiveSeason();
  if (season === 'christmas') return <SnowCap id={id} />;
  if (season === 'halloween') return <Cobweb id={id} />;
  return null;
});
