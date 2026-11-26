import { useAuthContext } from '~/hooks';
import { showPersonalMatterAtom } from '~/components/Leaf/Matter/preferences';
import ToggleSwitch from '../ToggleSwitch';

export default function ShowPersonalMatter() {
  const { user } = useAuthContext();
  if (!user?.id) return null;
  return (
    <ToggleSwitch
      stateAtom={showPersonalMatterAtom(user.id)}
      localizationKey="com_ui_matter_show_personal"
      switchId="showPersonalMatter"
    />
  );
}
