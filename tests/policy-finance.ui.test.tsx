// @vitest-environment jsdom
import { afterEach, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { AccessProvider } from '../src/app/access';
import { usePolicyFinance } from '../src/app/pages/finance/PolicyFinanceFields';
import { istanbulDay } from '../src/app/pages/renewals/renewal-deadline';
import type { PolicyFinance } from '../src/shared/finance';

afterEach(cleanup);
function start(code = 'CRM_OPEN_TERM', manage = true) {
  const submitted = vi.fn<(v: PolicyFinance | undefined) => void>();
  function Form() {
    const { fields, validate, value } = usePolicyFinance(
      { grossPremium: '2.500,75', currency: 'TRY', paymentMethodId: 'method' },
      code,
    );
    return (
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (validate()) submitted(value);
        }}
      >
        {fields}
        <button type="submit">Kaydet</button>
      </form>
    );
  }
  render(
    <AccessProvider
      activeSession
      owner={false}
      permissions={[
        'customer.read',
        'policy.read',
        'finance.read',
        ...(manage ? ['finance.manage'] : []),
      ]}
    >
      <Form />
    </AccessProvider>,
  );
  return submitted;
}
function change(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function save() {
  fireEvent.click(screen.getByRole('button', { name: 'Kaydet' }));
}
it('keeps no payment distinct from zero balance and lets the user postpone debt approval', () => {
  const sent = start();
  save();
  expect(sent).toHaveBeenLastCalledWith({ dueDate: '' });
  change(/^İlk ödeme/, '0,00');
  save();
  expect(sent).toHaveBeenLastCalledWith({ dueDate: '' });
  fireEvent.click(screen.getByRole('checkbox'));
  save();
  expect(sent).toHaveBeenLastCalledWith(undefined);
});
it('shows the actual balance, rejects future and excessive payments, clears the due date for full collection', () => {
  const sent = start();
  change(/Sıradaki ödeme/, '2035-01-01');
  change(/^İlk ödeme/, '2500,76');
  save();
  expect(screen.getByRole('alert').textContent).toContain('geçemez');
  change(/^İlk ödeme/, '500,74');
  save();
  expect(screen.getByRole('alert').textContent).toContain('nasıl');
  change(/Nasıl alındı/, 'BANK');
  change(/^Ödeme tarihi/, '2999-01-01');
  save();
  expect(sent).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('bugünden');
  change(/^Ödeme tarihi/, '2024-02-29');
  save();
  expect(screen.getByText(/Kalan 2.000,01/)).toBeTruthy();
  expect(sent).toHaveBeenLastCalledWith({
    dueDate: '2035-01-01',
    initial: { method: 'BANK', amount: '500.74', receivedDate: '2024-02-29' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Tamamını aldım' }));
  expect(sent).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText(/Sıradaki ödeme/)).toBeNull();
  save();
  expect(sent).toHaveBeenLastCalledWith({
    dueDate: '',
    initial: { method: 'BANK', amount: '2500.75', receivedDate: '2024-02-29' },
  });
});
it('keeps a card policy unpaid until explicitly filled, and suggests the known card method and today', () => {
  const sent = start('CRM_VIRTUAL_POS');
  save();
  expect(sent).toHaveBeenLastCalledWith(undefined);
  fireEvent.click(screen.getByRole('checkbox'));
  save();
  expect(sent).toHaveBeenLastCalledWith({ dueDate: '' });
  change(/^İlk ödeme/, '400');
  save();
  expect(sent).toHaveBeenLastCalledWith({
    dueDate: '',
    initial: { amount: '400.00', method: 'CARD', receivedDate: istanbulDay() },
  });
});
it('has no finance input for read-only staff and keeps deferred policy creation available', () => {
  const sent = start('OPEN_TERM', false);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.getByText(/Açık Vadeler/)).toBeTruthy();
  save();
  expect(sent).toHaveBeenLastCalledWith(undefined);
});
