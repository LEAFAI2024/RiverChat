import type { LeafWorkValue } from 'librechat-data-provider';
import useLocalize from '~/hooks/useLocalize';

export default function WorkDate({ value }: { value: LeafWorkValue | undefined }) {
  const localize = useLocalize();
  if (value === undefined || value === null || value === '')
    return <span className="text-text-secondary">{localize('com_ui_work_date_missing')}</span>;
  if (typeof value !== 'string')
    return <span className="text-text-secondary">{localize('com_ui_work_date_invalid')}</span>;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(
      value,
    );
  const calendar = match ? new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`) : null;
  if (
    !match ||
    !calendar ||
    !Number.isFinite(calendar.getTime()) ||
    calendar.toISOString().slice(0, 10) !== value.slice(0, 10) ||
    (match[4] !== undefined &&
      (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59)) ||
    (match[7] &&
      match[7] !== 'Z' &&
      (Number(match[7].slice(1, 3)) > 23 || Number(match[7].slice(4)) > 59))
  )
    return <span className="text-text-secondary">{localize('com_ui_work_date_invalid')}</span>;
  return (
    <div className="whitespace-nowrap">
      <time dateTime={value.replace(' ', 'T')}>{value.replace('T', ' ')}</time>
      {match[4] === undefined && (
        <p className="text-xs text-text-secondary">{localize('com_ui_work_time_missing')}</p>
      )}
    </div>
  );
}
