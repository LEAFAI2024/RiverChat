import { useRef, useState } from 'react';
import { dataService } from 'librechat-data-provider';
import type { FormEvent } from 'react';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';

/** Saves only the signed-in user's profile; company and Project access are separate. */
export default function OnboardingProfile({ onComplete }: { onComplete(profile: { name: string; phone: string }): void }) {
  const { user } = useAuthContext();
  const localize = useLocalize();
  const [name, setName] = useState(user?.name ?? '');
  const [phone, setPhone] = useState(user?.contactPhone ?? '');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const error = useRef<HTMLParagraphElement>(null);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setFailed(false);
    try {
      const saved = await dataService.saveOnboardingProfile({ name: name.trim(), phone: phone.trim() });
      if (saved.name !== name.trim() || saved.phone !== phone.trim()) throw new Error('PROFILE_NOT_PERSISTED');
      onComplete(saved);
    } catch { setFailed(true); requestAnimationFrame(() => error.current?.focus()); }
    finally { setSaving(false); }
  };
  return <form onSubmit={submit} className="flex flex-col gap-4" aria-labelledby="onboarding-profile-heading">
    <h2 id="onboarding-profile-heading" className="text-2xl font-semibold">{localize('com_onboarding_profile_title')}</h2>
    <label htmlFor="onboarding-name">{localize('com_onboarding_name')}</label>
    <input id="onboarding-name" autoComplete="name" required maxLength={200} value={name} onChange={(event) => setName(event.target.value)} disabled={saving} />
    <label htmlFor="onboarding-email">{localize('com_onboarding_email')}</label>
    <input id="onboarding-email" autoComplete="email" type="email" value={user?.email ?? ''} readOnly />
    <label htmlFor="onboarding-phone">{localize('com_onboarding_phone')}</label>
    <input id="onboarding-phone" autoComplete="tel" type="tel" required maxLength={64} value={phone} onChange={(event) => setPhone(event.target.value)} disabled={saving} />
    {failed && <p ref={error} tabIndex={-1} role="alert">{localize('com_onboarding_profile_error')}</p>}
    <button type="submit" disabled={saving}>{localize('com_onboarding_continue')}</button>
  </form>;
}
