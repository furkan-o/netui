import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/preact';
import { ErrorBoundary } from './ErrorBoundary';

function Boom({ message }: { message: string }) {
  if (message) throw new Error(message);
  return null;
}

describe('ErrorBoundary', () => {
  it('renders fallback on error and recovers on Try Again', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let shouldThrow = true;
    function Flaky() {
      if (shouldThrow) throw new Error('boom');
      return <p>Recovered</p>;
    }
    render(
      <ErrorBoundary>
        <Flaky />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert').textContent).toContain('boom');
    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(screen.getByText('Recovered')).toBeTruthy();
    spy.mockRestore();
  });

  it('resets automatically when resetKey changes', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { rerender } = render(
      <ErrorBoundary resetKey="/a">
        <Boom message="bad route" />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert').textContent).toContain('bad route');
    rerender(
      <ErrorBoundary resetKey="/b">
        <p>Safe route</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('Safe route')).toBeTruthy();
    spy.mockRestore();
  });

  it('shows upgrade reload guidance on chunk load errors', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary>
        <Boom message="Failed to fetch dynamically imported module: /assets/Foo.js" />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert').textContent).toContain('A newer version of netui may be available');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    spy.mockRestore();
  });
});
