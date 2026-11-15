import { useId } from 'react';
import { useLocalize } from '~/hooks';

/** Uses the same wording and radio layout as the WhatsApp account preference. */
export default function EmailReviewMode({
  mode,
  busy,
  error,
  onChange,
}: {
  mode: 'risk_policy' | 'manual_review' | null;
  busy: boolean;
  error: boolean;
  onChange: (mode: 'risk_policy' | 'manual_review') => void;
}) {
  const localize = useLocalize();
  const name = useId();
  return (
    <fieldset className="space-y-2" disabled={busy || mode === null}>
      <legend className="font-semibold">{localize('com_ui_whatsapp_review_mode_title')}</legend>
      {error && <p role="alert">{localize('com_ui_whatsapp_review_mode_error')}</p>}
      {mode !== null && (
        <>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name={name}
              checked={mode === 'risk_policy'}
              onChange={() => onChange('risk_policy')}
            />
            {localize('com_ui_whatsapp_review_mode_risk')}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name={name}
              checked={mode === 'manual_review'}
              onChange={() => onChange('manual_review')}
            />
            {localize('com_ui_whatsapp_review_mode_manual')}
          </label>
          <p className="text-text-secondary text-sm">
            {localize('com_ui_whatsapp_review_mode_description')}
          </p>
        </>
      )}
    </fieldset>
  );
}
