import { useState } from 'react';
import { NavigationDecision } from '../../components/layout/NavigationDecision';
import { Button } from '../../components/ui/button';

export function useOperationExit(
  kind: 'loss' | 'offer' | 'policy' | undefined,
  modified: boolean,
  locked: boolean,
  close: () => void,
) {
  const [asking, setAsking] = useState(false);
  function leave() {
    if (locked) return;
    setAsking(false);
    close();
  }
  return {
    requestExit: () => {
      if (locked) return;
      if (kind && modified) setAsking(true);
      else leave();
    },
    prompt: asking && (
      <NavigationDecision onStay={() => setAsking(false)}>
        <h2 id="navigation-decision-title">
          {kind === 'loss' ? 'Yenileme sonucu kaydedilmedi' : 'Poliçe taslağı açık'}
        </h2>
        <p>
          {kind === 'offer'
            ? 'Teklif kaydı korunur. Ayrılırsanız poliçeye yazdığınız bilgiler silinir.'
            : 'Ayrılırsanız bu formdaki değişiklikler kaybolur. Kayıtlı bilgiler korunur.'}
        </p>
        <div className="customer-form-actions">
          <Button type="button" onClick={() => setAsking(false)}>
            Forma dön
          </Button>
          <Button type="button" variant="outline" disabled={locked} onClick={leave}>
            Taslağı bırak ve ayrıl
          </Button>
        </div>
      </NavigationDecision>
    ),
  };
}
