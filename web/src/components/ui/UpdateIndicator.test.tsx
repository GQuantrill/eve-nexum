import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';

const status = { current: '6.34.0', latest: '6.35.0', updateAvailable: true, releaseUrl: 'https://example.invalid/r' };
vi.mock('../../hooks/useUpdateCheck', () => ({ useUpdateCheck: () => status }));
vi.mock('../../desktop/links', () => ({ openOutside: vi.fn() }));

import { UpdateIndicator } from './UpdateIndicator';

describe('UpdateIndicator', () => {
  beforeEach(() => { localStorage.clear(); status.latest = '6.35.0'; });

  it('hides until the next version, and comes back for a newer one', () => {
    const { container, rerender } = render(<UpdateIndicator />);
    fireEvent.click(container.querySelector('.toolbar__update')!);
    const items = screen.getAllByRole('menuitem');
    expect(items).toHaveLength(2);
    fireEvent.click(items[1]);
    expect(container.querySelector('.toolbar__update')).toBeNull();

    status.latest = '6.36.0';
    rerender(<UpdateIndicator />);
    expect(container.querySelector('.toolbar__update')).not.toBeNull();
  });
});
