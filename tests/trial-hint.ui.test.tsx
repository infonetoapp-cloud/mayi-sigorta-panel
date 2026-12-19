import { expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { TrialHint } from '../src/app/components/TrialHint';

it('flags explicit trial prefixes without matching ordinary names or partial strings', () => {
  const view = render(<TrialHint name="  test müşteri" />);
  try {
    expect(view.getByText('Deneme olabilir')).toBeTruthy();
    view.rerender(<TrialHint number="DENEME-801" />);
    expect(view.getByText('Deneme olabilir')).toBeTruthy();
    view.rerender(<TrialHint name="Testel Ticaret" number="2026-TEST" />);
    expect(view.container.textContent).toBe('');
  } finally {
    view.unmount();
  }
});
