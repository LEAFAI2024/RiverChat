import { useLocalize } from '~/hooks';

export default function BuildDate({ value }: { value?: string | null }) {
  const localize = useLocalize();
  return (
    <div className="text-text-secondary mr-2 ml-3 pb-2 text-xs" role="note">
      {localize('com_nav_about_build_date')}: {value || localize('com_nav_release_unavailable')}
    </div>
  );
}
