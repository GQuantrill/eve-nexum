import { describe, it, expect, vi } from 'vitest';

vi.mock('../db.js', () => ({ db: { query: vi.fn() } }));

import { parseStormTable } from './storms.js';

// The stormtrack page's shape: a layout table without the storm headers, then
// the storm table (no explicit <tbody>; the parser adds one, as browsers do).
const PAGE = `<!doctype html><html><body>
<table><tr><th>Menu</th></tr><tr><td>Home</td></tr></table>
<table class="storms">
  <thead><tr><th>Region</th><th>System</th><th>Name</th><th>Type</th>
    <th>Last Report</th><th>Hours in System</th><th>Reported By</th></tr></thead>
  <tr><td>Pure Blind</td><td><a href="#">G-M4I8</a></td><td>Plasma B</td><td>Plasma</td>
    <td>Dec-23@16:46</td><td> 6 </td><td>Pilot One</td></tr>
  <tr><td>Wicked Creek</td><td>J-RXYN</td><td>Electric A</td><td>Electric</td>
    <td>Dec-23@16:46</td><td>n/a</td><td>Pilot Two</td></tr>
  <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
</table></body></html>`;

describe('parseStormTable', () => {
  it('reads the storm rows by header label', async () => {
    const rows = await parseStormTable(PAGE);
    expect(rows).toEqual([
      { systemName: 'G-M4I8', regionName: 'Pure Blind', stormName: 'Plasma B', stormType: 'plasma',
        lastReport: 'Dec-23@16:46', hoursInSystem: 6, reportedBy: 'Pilot One' },
      { systemName: 'J-RXYN', regionName: 'Wicked Creek', stormName: 'Electric A', stormType: 'electric',
        lastReport: 'Dec-23@16:46', hoursInSystem: null, reportedBy: 'Pilot Two' },
    ]);
  });

  it('follows the columns when the site reorders them', async () => {
    const page = `<table><tr><th>System</th><th>Region</th><th>Type</th></tr>
      <tr><td>Q7-FZ8</td><td>Insmother</td><td>Gamma</td></tr></table>`;
    const rows = await parseStormTable(page);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ systemName: 'Q7-FZ8', regionName: 'Insmother', stormType: 'gamma' });
  });

  it('throws when there is no storm table', async () => {
    await expect(parseStormTable('<table><tr><th>Menu</th></tr></table>')).rejects.toThrow('storm table not found');
  });
});
