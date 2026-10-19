import { useId, useState } from 'react';
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@librechat/client';
import type { WhatsAppAccount } from 'librechat-data-provider';
import { useWhatsAppSettings } from '~/data-provider/Leaf/whatsapp';
import useLocalize from '~/hooks/useLocalize';
import DailySummary from './DailySummary';
import Status from './Status';

export default function Settings({
  userId,
  account,
  reload,
}: {
  userId: string;
  account: WhatsAppAccount;
  reload: () => void;
}) {
  const localize = useLocalize();
  const id = useId();
  const [mode, setMode] = useState(account.settings.mode);
  const [voiceTranscriptionEnabled, setVoiceTranscriptionEnabled] = useState(
    account.settings.voiceTranscriptionEnabled,
  );
  const [dailySummaryOpen, setDailySummaryOpen] = useState(false);
  const save = useWhatsAppSettings(userId, account.id);
  const submit = () =>
    save.mutate({
      settings: { ...account.settings, mode, voiceTranscriptionEnabled },
      expectedRevision: account.revision,
    });
  return (
    <>
      <section
        className="border-border-light space-y-4 border-b p-4"
        aria-labelledby={`${id}-settings-title`}
      >
        <h2 id={`${id}-settings-title`} className="font-semibold">
          {localize('com_ui_whatsapp_settings')}
        </h2>
        <div className="flex flex-wrap items-start gap-4">
          <div className="w-full space-y-2 sm:w-48">
            <Label htmlFor={`${id}-mode`}>{localize('com_ui_whatsapp_participation')}</Label>
            <Select
              value={mode}
              onValueChange={(value) => {
                if (value === 'off' || value === 'draft') {
                  setMode(value);
                  save.reset();
                }
              }}
              disabled={save.isLoading}
            >
              <SelectTrigger id={`${id}-mode`} aria-describedby={`${id}-mode-help`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="off">{localize('com_ui_whatsapp_off')}</SelectItem>
                <SelectItem value="draft">{localize('com_ui_whatsapp_draft')}</SelectItem>
                <SelectItem value="auto" disabled>
                  {localize('com_ui_whatsapp_auto')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="w-full space-y-2 sm:w-48">
            <Label htmlFor={`${id}-timezone`}>{localize('com_ui_whatsapp_timezone')}</Label>
            <Input id={`${id}-timezone`} value={account.settings.timeZone} readOnly />
          </div>
        </div>
        <p id={`${id}-mode-help`} className="text-text-secondary text-sm">
          {localize('com_ui_whatsapp_mode_help')}
        </p>
        <p className="text-text-secondary text-sm">{localize('com_ui_whatsapp_draft_help')}</p>
        <div className="flex max-w-xl items-center justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor={`${id}-transcription`}>
              {localize('com_ui_whatsapp_transcription_enable')}
            </Label>
            <p className="text-text-secondary text-sm">
              {localize('com_ui_whatsapp_transcription_help')}
            </p>
          </div>
          <Switch
            id={`${id}-transcription`}
            aria-label={localize('com_ui_whatsapp_transcription_enable')}
            checked={voiceTranscriptionEnabled}
            disabled={save.isLoading}
            onCheckedChange={(enabled) => {
              setVoiceTranscriptionEnabled(enabled);
              save.reset();
            }}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            onClick={submit}
            disabled={
              save.isLoading ||
              mode === 'auto' ||
              (mode === account.settings.mode &&
                voiceTranscriptionEnabled === account.settings.voiceTranscriptionEnabled)
            }
          >
            {localize(save.isLoading ? 'com_ui_whatsapp_saving' : 'com_ui_whatsapp_save')}
          </Button>
          <Button variant="outline" onClick={reload} disabled={save.isLoading}>
            {localize('com_ui_whatsapp_reload_settings')}
          </Button>
          {save.isSuccess && <p role="status">{localize('com_ui_whatsapp_saved')}</p>}
        </div>
        <Status error={save.error} retry={submit} loading={save.isLoading} />
      </section>
      <details
        className="border-border-light border-b p-4"
        onToggle={(event) => setDailySummaryOpen(event.currentTarget.open)}
      >
        <summary className="text-text-primary cursor-pointer font-semibold">
          {localize('com_ui_whatsapp_daily_summary')}
        </summary>
        {dailySummaryOpen && <DailySummary userId={userId} accountId={account.id} />}
      </details>
    </>
  );
}
