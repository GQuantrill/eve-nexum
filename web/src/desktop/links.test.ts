import { describe, it, expect } from 'vitest';
import { outsideLink } from './links';

const here = 'https://nexum.example/map/1';
const link = (href: string, target = '', download = false) => {
  const a = document.createElement('a');
  a.setAttribute('href', href);
  if (target) a.target = target;
  if (download) a.setAttribute('download', '');
  return a;
};

describe('outside links', () => {
  it('sends new-window and other-site links to the browser', () => {
    expect(outsideLink(link('/help/', '_blank'), here)).toBe('https://nexum.example/help/');
    expect(outsideLink(link('https://zkillboard.com/kill/1/', '_blank'), here)).toBe('https://zkillboard.com/kill/1/');
    expect(outsideLink(link('https://evemaps.dotlan.net/'), here)).toBe('https://evemaps.dotlan.net/');
  });

  it('leaves in-app links, downloads and other schemes alone', () => {
    expect(outsideLink(link('/map/2'), here)).toBeNull();
    expect(outsideLink(link('#x'), here)).toBeNull();
    expect(outsideLink(link('blob:https://nexum.example/x', '_blank', true), here)).toBeNull();
    expect(outsideLink(link('javascript:alert(1)', '_blank'), here)).toBeNull();
    expect(outsideLink(link('mailto:a@b.c', '_blank'), here)).toBeNull();
  });
});
