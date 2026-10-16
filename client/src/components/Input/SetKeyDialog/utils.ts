import type { TOptions } from 'i18next';
import type { TranslationKeys } from '~/hooks';
import { formatDisplayDateTime } from '~/utils/date';

type Localize = (phraseKey: TranslationKeys, options?: TOptions) => string;

export function formatKeyExpiryLabel(localize: Localize, expiry: string): string {
  const formattedExpiry = formatDisplayDateTime(new Date(expiry));
  const localizedLabel = localize('com_endpoint_config_key_encryption', {
    0: formattedExpiry,
  });

  return localizedLabel.includes(formattedExpiry)
    ? localizedLabel
    : `${localizedLabel} ${formattedExpiry}`;
}
