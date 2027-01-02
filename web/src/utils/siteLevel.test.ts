import { describe, it, expect } from 'vitest';
import { siteLevel, siteLevelLabel, levelSpace, siteKey } from './siteLevel';

describe('siteLevel', () => {
  it('reads the level whatever the faction', () => {
    expect(siteLevel('Ruined Sansha Temple Site')).toBe(2);
    expect(siteLevel('Ruined Guristas Temple Site')).toBe(2);
    expect(siteLevel('Crumbling Blood Raider Crystal Quarry')).toBe(2);
    expect(siteLevel('Local Serpentis Backup Server')).toBe(4);
    expect(siteLevel('Superior Sleeper Cache')).toBe(5);
  });

  it('puts True Sansha Fleet Staging Point at level 4', () => {
    expect(siteLevel('True Sansha Fleet Staging Point')).toBe(4);
  });

  it('puts every AEGIS site at level 3', () => {
    expect(siteLevel('AEGIS Secure Transfer Facility')).toBe(3);
    expect(siteLevel('Aegis Capital Ship Security Facility', 'NS')).toBe(3);
    expect(siteLevel('AEGIS Secure Capital Construction Forges', 'C4')).toBe(3);
  });

  it('uses the system for the two pirate kinds that differ', () => {
    expect(siteLevel('Ruined Sansha Crystal Quarry', 'NS')).toBe(4);
    expect(siteLevel('Ruined Guristas Crystal Quarry', 'C2')).toBe(3);
    expect(siteLevel('Central Angel Data Mining Site', 'NS')).toBe(4);
    expect(siteLevel('Central Angel Data Mining Site', 'C5')).toBe(3);
    // Without knowing the system, no guess.
    expect(siteLevel('Ruined Sansha Crystal Quarry')).toBeNull();
    expect(siteLevel('Ruined Sansha Crystal Quarry', 'Pochven')).toBeNull();
  });

  it('puts a Detected Guristas crystal site at level 5', () => {
    expect(siteLevel('Detected Ruined Guristas Crystal Quarry', 'NS')).toBe(5);
    expect(siteLevel('detected  ruined gurista crystal quarry', 'C3')).toBe(5);
    expect(siteLevel('Detected Crumbling Guristas Crystal Quarry')).toBe(5);
    // Not Detected, another faction, or not a crystal site: the usual level.
    expect(siteLevel('Ruined Guristas Crystal Quarry', 'NS')).toBe(4);
    expect(siteLevelLabel('Detected Ruined Sansha Crystal Quarry', 'NS')).toBe('4');
    expect(siteLevelLabel('Detected Ruined Guristas Temple Site', 'NS')).toBe('2');
  });

  it('puts every ghost site at level 3', () => {
    expect(siteLevel('Lesser Serpentis Covert Research Facility', 'HS')).toBe(3);
    expect(siteLevel('Guristas Covert Research Facility', 'LS')).toBe(3);
    expect(siteLevel('Improved Sansha Covert Research Facility', 'NS')).toBe(3);
    expect(siteLevel('Superior Blood Raider Covert Research Facility', 'C3')).toBe(3);
  });

  it('levels the rogue drone data sites, at the lower level where listed at two', () => {
    expect(siteLevel('Abandoned Research Complex DA005')).toBe(1);
    expect(siteLevel('abandoned research complex da025')).toBe(3);
    expect(siteLevelLabel('Abandoned Research Complex DA015')).toBe('2');
    expect(siteLevelLabel('Abandoned Research Complex DG003')).toBe('1');
    expect(siteLevelLabel('Abandoned Research Complex DM083')).toBe('2');
    // Never a range: a site is one level in game.
    expect(siteLevel('Abandoned Research Complex DC035')).toBe(2);
    expect(siteLevelLabel('Ruined Sansha Crystal Quarry', 'NS')).toBe('4');
    expect(siteLevelLabel('Something Else')).toBeNull();
  });

  it('levels combat signatures it knows', () => {
    expect(siteLevel('Observatory Infiltration', 'LS')).toBe(2);
  });

  it('levels gas sites', () => {
    expect(siteLevelLabel('Calabash Nebula')).toBe('1');
    expect(siteLevelLabel('Cheetah Nebula')).toBe('2');
    expect(siteLevelLabel('Leopard Nebula')).toBe('4');
    expect(siteLevelLabel('PDW-09FX Frentix Production Facility')).toBe('4');
    expect(siteLevelLabel('Emerald Nebula')).toBe('3');
    expect(siteLevelLabel('Polar Bear Nebula')).toBe('3');
    // A gas site, not a Sleeper relic site, whatever the hole.
    expect(siteLevelLabel('Forgotten Nebula', 'C2')).toBe('3');
    expect(siteLevelLabel('Barren Perimeter Reservoir', 'C1')).toBe('1');
    expect(siteLevelLabel('Token Perimeter Reservoir', 'C1')).toBe('1');
    expect(siteLevelLabel('Minor Perimeter Reservoir', 'C1')).toBe('1');
    expect(siteLevelLabel('Ordinary Perimeter Reservoir', 'C2')).toBe('1');
    expect(siteLevelLabel('Sizeable Perimeter Reservoir')).toBe('1');
    expect(siteLevelLabel('Sizable Perimeter Reservoir', 'C2')).toBe('1');
    expect(siteLevelLabel('Vital Core Reservoir', 'C6')).toBe('3');
    expect(siteLevelLabel('Guristas Chemical Lab', 'NS')).toBe('3');
    expect(siteLevelLabel('Unknown Nebula')).toBeNull();
  });

  it('levels DED complexes by rating', () => {
    expect(siteLevel('Serpentis Drug Outlet', 'HS')).toBe(1);
    expect(siteLevel('Guristas Scout Outpost', 'LS')).toBe(1);
    expect(siteLevel("Angel's Red Light District")).toBe(2);
    expect(siteLevel('Sansha War Supply Complex', 'NS')).toBe(2);
    expect(siteLevel('Gurista Military Operations Complex', 'NS')).toBe(3);
    expect(siteLevel('Angel Military Operations Complex')).toBe(3);
    expect(siteLevel('The Maze')).toBe(3);
    expect(siteLevel('Centus Assembly T.P. Co.')).toBe(3);
    expect(siteLevelLabel('Outgrowth Rogue Drone Hive')).toBe('2');
  });

  it('levels unrated complexes and their drone equivalents', () => {
    expect(siteLevel('Angel Hideout', 'HS')).toBe(1);
    expect(siteLevelLabel('Guristas Watch')).toBe('1');
    expect(siteLevelLabel('Blood Raider Vigil', 'NS')).toBe('3');
    expect(siteLevel('Angel Vigil')).toBe(3);
    expect(siteLevel('Serpentis Outpost', 'LS')).toBe(2);
    expect(siteLevel('Minor Sansha Annex', 'NS')).toBe(2);
    expect(siteLevel('Sansha Base', 'NS')).toBe(1);
    expect(siteLevel("Blood Raider Base", 'NS')).toBe(1);
    expect(siteLevel("Sansha's Fortress", 'NS')).toBe(1);
    expect(siteLevel('Angel Fortress')).toBe(1);
    expect(siteLevel('Eagle Nebula')).toBe(3);
    expect(siteLevel('Blood Raider Military Complex', 'NS')).toBe(2);
    expect(siteLevel('Angel Military Complex')).toBe(2);
    expect(siteLevel('Angel Provincial HQ', 'NS')).toBe(3);
    expect(siteLevel('Guristas Provincial HQ')).toBe(3);
    expect(siteLevel('Haunted Yard')).toBe(1);
    expect(siteLevelLabel('Chemical Yard')).toBe('1');
    expect(siteLevel('Rogue Trial Yard')).toBe(2);
    expect(siteLevel('Independence', 'NS')).toBe(1);
    expect(siteLevel('Rogue Drone Radiance')).toBe(1);
    expect(siteLevel('Hierarchy')).toBe(3);
    expect(siteLevelLabel('Infested Carrier')).toBe('2');
    // Not to be confused with the DED ones.
    expect(siteLevel('Angel Military Operations Complex')).toBe(3);
    expect(siteLevel('Sansha Military Outpost')).toBe(1);
  });

  it('puts every digital chemical lab at level 4, bar Digital Matrix and Circuitry at 3', () => {
    expect(siteLevel('Digital Matrix', 'NS')).toBe(3);
    expect(siteLevel('Digital Circuitry')).toBe(3);
    expect(siteLevel('Digital Tessellation')).toBe(4);
    expect(siteLevel('digital  plexus chemical lab')).toBe(4);
    expect(siteLevelLabel('Guristas Chemical Lab')).toBe('3');
    expect(siteLevelLabel('Blood Raider Chemical Lab', 'NS')).toBe('3');
  });

  it('levels hidden ore deposits', () => {
    expect(siteLevel('Hidden Omber Deposit', 'HS')).toBe(2);
    expect(siteLevel('Hidden Gneiss Deposit')).toBe(2);
    expect(siteLevel('Hidden Dark Ochre and Gneiss Deposit')).toBe(2);
    expect(siteLevelLabel('Hidden Arkonor Deposit', 'NS')).toBe('1');
    expect(siteLevelLabel('Hidden Mercoxit Deposit')).toBe('1');
    expect(siteLevel('Hidden Arkonor Deposit')).toBe(1);
  });

  it('levels the other data and combat sites', () => {
    expect(siteLevel('SCC Secure Key Storage', 'LS')).toBe(2);
    expect(siteLevel('Deepflow Rift', 'C3')).toBe(1);
    expect(siteLevel('Deepflow Rift', 'NS')).toBe(1);
    expect(siteLevelLabel('Collapsed Drifter Cache')).toBe('3');
    expect(siteLevelLabel('Collapsed Drifter Cache', 'C3')).toBe('3');
    expect(siteLevel('Collapsed Drifter Cache', 'C5')).toBe(3);
    expect(siteLevelLabel('Collapsed Drifter Cache', 'NS')).toBe('3');
    expect(siteLevel('Fabricated Rogue Cache')).toBe(3);
    expect(siteLevel('Fabricated Drone Cache')).toBe(3);
    expect(siteLevel('Rogue Fabricated Cache')).toBe(3);
    expect(siteLevel('Overmind Nursery Grove', 'Pochven')).toBe(3);
    expect(siteLevel('Caldari Operation Center', 'LS')).toBe(3);
    expect(siteLevel('Minmatar Operation Center')).toBe(3);
    expect(siteLevelLabel('Crimson Network Hub')).toBe('2');
    expect(siteLevelLabel('Wightstorm Comms Relay')).toBe('3');
    expect(siteLevelLabel('Wightstorm Crypto Facility')).toBe('4');
    expect(siteLevelLabel('Minecore Harvester Depot')).toBe('2');
    expect(siteLevelLabel('Ancient Ruins')).toBe('3');
    expect(siteLevelLabel('Cardinal Nebula')).toBe('4');
    expect(siteLevelLabel('Rimy Nebula')).toBe('4');
    expect(siteLevelLabel('Duo Nebula')).toBe('3');
    expect(siteLevelLabel('Red Dragonfly Nebula')).toBe('4');
  });

  it('shows low-sec Regional Data Mining Site as 2-3', () => {
    expect(siteLevelLabel('Regional Sansha Data Mining Site', 'LS')).toBe('2');
    expect(siteLevelLabel('Local Serpentis Data Mining Site', 'HS')).toBe('1');
  });

  it('gives a Detected site the plain level, bar the Guristas crystal', () => {
    expect(siteLevelLabel('Detected Central Sansha Data Mining Site', 'NS')).toBe('4');
    // A Detected crystal site other than Guristas is its plain level.
    expect(siteLevelLabel('Detected Ruined Sansha Crystal Quarry', 'NS')).toBe('4');
    expect(siteLevelLabel('Detected Ruined Angel Crystal Quarry', 'NS')).toBe('4');
    expect(siteLevelLabel('  detected  CENTRAL guristas   survey site ', 'NS')).toBe('2');
    expect(siteLevel('Detected Central Sansha Data Mining Site', 'NS')).toBe(4);
    // The Guristas crystal quirk stays a flat 5.
    expect(siteLevelLabel('Detected Ruined Guristas Crystal Quarry', 'NS')).toBe('5');
    // Plain ones unchanged.
    expect(siteLevelLabel('Central Sansha Data Mining Site', 'NS')).toBe('4');
  });

  it('keeps the pirate sites\' own levels inside wormholes', () => {
    expect(siteLevel('Ruined Sansha Temple Site', 'C5')).toBe(2);
    expect(siteLevel('Local Serpentis Backup Server', 'C3')).toBe(4);
    expect(siteLevel('Central Angel Data Mining Site', 'C5')).toBe(3);
    expect(siteLevel('The Silent Battleground', 'C13')).toBe(5);
  });

  it('puts every wormhole Sleeper site at level 3, whatever the hole', () => {
    expect(siteLevel('Unsecured Perimeter Amplifier', 'C1')).toBe(3);
    expect(siteLevel('Forgotten Frontier Quarantine Outpost', 'C3')).toBe(3);
    expect(siteLevel('Unsecured Frontier Digital Nexus', 'C4')).toBe(3);
    expect(siteLevel('Unsecured Core Emergence', 'C5')).toBe(3);
    expect(siteLevel('Forgotten Core Circuitry', 'C5')).toBe(3);
    expect(siteLevel('Detected Unsecured Core Emergence', 'C6')).toBe(3);
    expect(siteLevel('Forgotten Perimeter Gateway', 'C13')).toBe(3);
    expect(siteLevel('Unsecured Frontier Trinary Hub', 'Thera')).toBe(3);
    // Outside wormhole space there's nothing to go on.
    expect(siteLevel('Forgotten Perimeter Gateway')).toBeNull();
    expect(siteLevel('Forgotten Perimeter Gateway', 'NS')).toBeNull();
  });

  it('copes with pasted names', () => {
    expect(siteLevel('  CENTRAL guristas   survey site ')).toBe(2);
    expect(siteKey('Ruined Blood Raiders Monument Site')).toBe('ruined monument site');
  });

  it('has no level for sites not on the list', () => {
    expect(siteLevel('')).toBeNull();
    expect(siteLevel(null)).toBeNull();
  });
});

describe('levelSpace', () => {
  it('maps system classes', () => {
    expect(levelSpace('NS')).toBe('null');
    expect(levelSpace('C3')).toBe('wh');
    expect(levelSpace('C13')).toBe('wh');
    expect(levelSpace('Thera')).toBe('wh');
    expect(levelSpace('HS')).toBe('other');
    expect(levelSpace('Pochven')).toBe('other');
    expect(levelSpace(undefined)).toBe('other');
  });
});
