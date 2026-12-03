import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSetRecoilState } from 'recoil';
import { dataService } from 'librechat-data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';
import OnboardingProfile from './OnboardingProfile';
import OnboardingProjects from './OnboardingProjects';
import store from '~/store';

type Company = { companyId: string; name: string };
type PmsSuggestion = { projectId: string; projectName: string; companyName: string | null };
type FounderDraft = { companyId: string; operationId: string; name: string };

export default function Onboarding() {
  const { user } = useAuthContext();
  const setUser = useSetRecoilState(store.user);
  const localize = useLocalize();
  const navigate = useNavigate();
  const [step, setStep] = useState<'profile' | 'choice' | 'company' | 'projects'>('profile');
  const [pendingChoice, setPendingChoice] = useState<{ mode: 'personal' } | { mode: 'company'; companyId: string; operationId?: string } | null>(null);
  const [founderKey, setFounderKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [companies, setCompanies] = useState<Company[]>([]);
  const [suggestions, setSuggestions] = useState<PmsSuggestion[]>([]);
  const [suggestionError, setSuggestionError] = useState(false);
  const [requested, setRequested] = useState<Company[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (step !== 'choice') return;
    let active = true;
    setSuggestions([]);
    setSuggestionError(false);
    dataService.getOnboardingPmsSuggestions().then((result) => {
      if (active) setSuggestions(result.suggestions);
    }).catch(() => { if (active) setSuggestionError(true); });
    return () => { active = false; };
  }, [step, user?.id]);
  useEffect(() => {
    if (step !== 'company') return;
    let active = true;
    dataService.getOnboardingMyRequests().then(({ requests }) => {
      if (!active) return;
      if (user?.id) {
        for (const item of requests) {
          if (item.status === 'rejected' && !requests.some((other) => other.companyId === item.companyId && other.status !== 'rejected'))
            sessionStorage.removeItem(`onboarding-request:${user.id}:${item.companyId}`);
        }
      }
      setRequested(requests.filter((item) => item.status !== 'rejected').map((item) => ({ companyId: item.companyId, name: '' })));
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [step, user?.id]);
  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(false);
    try { await task(); } catch { setError(true); } finally { setBusy(false); }
  };
  const finish = async (input: { mode: 'personal' } | { mode: 'company'; companyId: string; operationId?: string }) => {
    const result = await dataService.completeOnboarding(input);
    if (result.status !== 'complete' || result.mode !== input.mode) throw new Error('ONBOARDING_NOT_COMPLETED');
    if (founderKey) sessionStorage.removeItem(founderKey);
    setUser((current) => current ? { ...current, onboardingStatus: 'complete', onboardingMode: input.mode, leafWorkspaceSetupStatus: 'complete' } : current);
    navigate('/assistant', { replace: true });
  };
  const choose = async (input: { mode: 'personal' } | { mode: 'company'; companyId: string; operationId?: string }, key?: string) => {
    if (user?.provider === 'leaf') { setPendingChoice(input); setFounderKey(key ?? null); setStep('projects'); return; }
    await finish(input);
    if (key) sessionStorage.removeItem(key);
  };
  const createCompany = async () => {
    if (!user?.id || !query.trim()) throw new Error('COMPANY_NAME_REQUIRED');
    const storageKey = `onboarding-founder:${user.id}:${encodeURIComponent(query.trim())}`;
    const saved = sessionStorage.getItem(storageKey);
    let draft: FounderDraft | undefined;
    if (saved) {
      try { draft = JSON.parse(saved) as FounderDraft; } catch { throw new Error('FOUNDER_DRAFT_INVALID'); }
      if (draft.name !== query.trim()) throw new Error('FOUNDER_DRAFT_INVALID');
    }
    draft ??= { companyId: crypto.randomUUID(), operationId: crypto.randomUUID(), name: query.trim() };
    sessionStorage.setItem(storageKey, JSON.stringify(draft));
    const company = await dataService.registerOnboardingCompany({ ...draft, profile: { kind: 'commercial', legalName: null, registrationNumber: null, address: null, contactNumber: null, contactEmail: null, latitude: null, longitude: null, chairpersonName: null } });
    if (company.status !== 'complete' || company.companyId !== draft.companyId || company.operationId !== draft.operationId) throw new Error('COMPANY_NOT_REGISTERED');
    await choose({ mode: 'company', companyId: draft.companyId, operationId: draft.operationId }, storageKey);
  };
  return <main className="mx-auto flex max-w-xl flex-col gap-4 p-6">
    {step === 'profile' && <OnboardingProfile onComplete={(profile) => { setUser((current) => current ? { ...current, name: profile.name, contactPhone: profile.phone } : current); setStep('choice'); }} />}
    {step === 'choice' && <>
      <h1>{localize('com_onboarding_use_title')}</h1>
      {suggestionError && <p role="alert">{localize('com_onboarding_pms_unavailable')}</p>}
      {suggestions.length > 0 && <section aria-labelledby="onboarding-pms-heading">
        <h2 id="onboarding-pms-heading">{localize('com_onboarding_pms_heading')}</h2>
        <p>{localize('com_onboarding_pms_notice')}</p>
        <ul>{suggestions.map((item) => <li key={`${item.projectId}:${item.companyName ?? ''}`}>
          <span>{item.projectName}{item.companyName ? ` — ${item.companyName}` : ''}</span>
          {item.companyName && <button type="button" disabled={busy} onClick={() => void run(async () => {
            const name = item.companyName;
            if (!name) return;
            setQuery(name); setStep('company');
            setCompanies((await dataService.searchOnboardingCompanies(name)).companies);
          })}>{localize('com_onboarding_pms_find_company')}</button>}
        </li>)}</ul>
      </section>}
      <button disabled={busy} onClick={() => void run(() => choose({ mode: 'personal' }))}>{localize('com_onboarding_personal')}</button>
      <button disabled={busy} onClick={() => setStep('company')}>{localize('com_onboarding_company')}</button>
    </>}
    {step === 'company' && <>
      <h1>{localize('com_onboarding_find_company')}</h1>
      <p>{localize('com_onboarding_company_approval')}</p>
      <label htmlFor="onboarding-company">{localize('com_onboarding_company_name')}</label>
      <input id="onboarding-company" value={query} maxLength={200} onChange={(event) => setQuery(event.target.value)} />
      <button disabled={busy || query.trim().length < 2} onClick={() => void run(async () => setCompanies((await dataService.searchOnboardingCompanies(query.trim())).companies))}>{localize('com_onboarding_search')}</button>
      <ul>{companies.map((company) => <li key={company.companyId}>{company.name} <button disabled={busy || requested.some((item) => item.companyId === company.companyId)} onClick={() => void run(async () => {
        if (!user?.id) throw new Error('USER_REQUIRED');
        const key = `onboarding-request:${user.id}:${company.companyId}`;
        const requestId = sessionStorage.getItem(key) ?? crypto.randomUUID();
        sessionStorage.setItem(key, requestId);
        let response = await dataService.requestOnboardingCompany(company.companyId, requestId);
        if (response.request.status === 'rejected') {
          const retryId = crypto.randomUUID();
          sessionStorage.setItem(key, retryId);
          response = await dataService.requestOnboardingCompany(company.companyId, retryId);
        }
        if (response.request.companyId !== company.companyId || !['pending', 'approved'].includes(response.request.status)) throw new Error('COMPANY_REQUEST_NOT_ACCEPTED');
        setRequested((items) => [...items, company]);
      })}>{localize('com_onboarding_request_join')}</button></li>)}</ul>
      {requested.length > 0 && <><p>{localize('com_onboarding_pending')}</p><button disabled={busy} onClick={() => void run(() => choose({ mode: 'company', companyId: requested[0].companyId }))}>{localize('com_onboarding_continue')}</button></>}
      <button disabled={busy || query.trim().length < 2} onClick={() => void run(createCompany)}>{localize('com_onboarding_create_company')}</button>
    </>}
    {step === 'projects' && pendingChoice && <OnboardingProjects busy={busy} onComplete={() => void run(() => finish(pendingChoice))} />}
    {error && <p role="alert">{localize('com_onboarding_error')}</p>}
  </main>;
}
