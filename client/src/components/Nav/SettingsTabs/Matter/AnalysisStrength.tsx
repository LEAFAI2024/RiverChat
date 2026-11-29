import { useEffect, useState } from 'react';
import { Dropdown, useToastContext } from '@librechat/client';
import { useGetUserQuery, useUpdateUserPreferencesMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';

const DEFAULT_SCORE = 3;
const SCORE_OPTIONS = [1, 2, 3, 4, 5].map((score) => ({
  value: String(score),
  label: String(score),
}));

export default function MatterAnalysisStrength() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { data: user } = useGetUserQuery();
  const savedScore = user?.personalization?.matterObservationMinimumScore ?? DEFAULT_SCORE;
  const [score, setScore] = useState(String(savedScore));

  useEffect(() => setScore(String(savedScore)), [savedScore]);

  const mutation = useUpdateUserPreferencesMutation({
    onSuccess: () =>
      showToast({ message: localize('com_ui_preferences_updated'), status: 'success' }),
    onError: () => {
      setScore(String(savedScore));
      showToast({ message: localize('com_ui_error_updating_preferences'), status: 'error' });
    },
  });

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <div id="matter-analysis-strength-label" className="text-text-primary text-sm">
          {localize('com_ui_matter_analysis_strength')}
        </div>
        <p id="matter-analysis-strength-description" className="text-text-secondary mt-1 text-xs">
          {localize('com_ui_matter_analysis_strength_description')}
        </p>
      </div>
      <Dropdown
        value={score}
        options={SCORE_OPTIONS}
        onChange={(value) => {
          const next = Number(value);
          if (!Number.isInteger(next) || next < 1 || next > 5) return;
          setScore(value);
          mutation.mutate({ matterObservationMinimumScore: next });
        }}
        disabled={mutation.isLoading || !user}
        testId="matter-analysis-strength"
        aria-labelledby="matter-analysis-strength-label"
        aria-describedby="matter-analysis-strength-description"
        className="shrink-0"
        triggerClassName="w-full sm:w-[12rem]"
      />
    </div>
  );
}
