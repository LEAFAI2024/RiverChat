import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Input } from '@librechat/client';
import {
  useCommunityContactProfile,
  useCommunityContacts,
} from '~/data-provider/Leaf/communityContacts';
import { useCommunityResidents } from '~/data-provider/Leaf/communityResidents';
import { formatDisplayDateTime } from '~/utils/date';
import useLocalize from '~/hooks/useLocalize';

export default function Community({ userId, groupId }: { userId: string; groupId: string }) {
  const localize = useLocalize();
  const communityText = localize;
  const contacts = useCommunityContacts(userId, groupId);
  const residents = useCommunityResidents(userId, groupId);
  const detailId = useId();
  const managementPanel = useRef<HTMLElement>(null);
  const managementPanelHeight = useRef(0);
  const scope = JSON.stringify([userId, groupId, contacts.generation, contacts.active]);
  const [view, setView] = useState({
    scope,
    search: '',
    selectedId: '',
    profileRequestedId: '',
  });
  const [residentView, setResidentView] = useState({ scope, unit: '' });
  if (view.scope !== scope) setView({ scope, search: '', selectedId: '', profileRequestedId: '' });
  if (residentView.scope !== scope) setResidentView({ scope, unit: '' });
  const unit = residentView.scope === scope ? residentView.unit : '';
  const search = view.scope === scope ? view.search : '';
  const selectedId = view.scope === scope ? view.selectedId : '';
  const items = contacts.data?.items;
  const selected = items?.find((item) => item.leafUserId === selectedId);
  const profileRequested =
    selected !== undefined &&
    view.scope === scope &&
    view.profileRequestedId === selected.leafUserId;
  const profile = useCommunityContactProfile(
    userId,
    groupId,
    selected?.leafUserId ?? '',
    profileRequested,
  );
  const query = search.trim().toLocaleLowerCase();
  const matches = items?.filter((item) =>
    [item.legalName, item.email, item.phone, ...item.roles.map((role) => role.name)].some(
      (value) => value !== undefined && value.toLocaleLowerCase().includes(query),
    ),
  );
  const visible = query ? matches : items;
  const communityScopeVerified =
    contacts.readable && !contacts.isFetching && (!contacts.error || contacts.missing);
  const residentLookupEnabled = communityScopeVerified;
  // Keep the scroll container's height stable while cached contact details are hidden for recheck.
  useLayoutEffect(() => {
    if (!communityScopeVerified || !contacts.data) return;
    const panel = managementPanel.current;
    if (!panel) return;
    const measure = () => {
      managementPanelHeight.current = Math.ceil(panel.getBoundingClientRect().height);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [communityScopeVerified, contacts.data, profile.data, search, selectedId]);
  return (
    <section
      className="text-text-primary min-w-0 space-y-4 p-4 sm:p-6"
      aria-busy={contacts.isFetching || contacts.isSyncing || residents.isSearching}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">
          {communityText('com_ui_contacts_community_title')}
        </h2>
        <Button
          variant="outline"
          disabled={!contacts.readable || contacts.isSyncing}
          onClick={contacts.startSync}
        >
          {communityText(
            contacts.isSyncing
              ? 'com_ui_contacts_community_syncing'
              : 'com_ui_contacts_community_sync',
          )}
        </Button>
      </div>
      {contacts.isSyncing && (
        <p role="status">{communityText('com_ui_contacts_community_syncing')}</p>
      )}
      {contacts.syncError && (
        <Alert variant="error">{communityText('com_ui_contacts_community_sync_error')}</Alert>
      )}
      {contacts.syncSucceeded && (
        <p role="status">{communityText('com_ui_contacts_community_synced')}</p>
      )}
      {!contacts.active && <p role="alert">{localize('com_ui_contacts_session_locked')}</p>}
      {contacts.active && !groupId.trim() && (
        <p role="status">{communityText('com_ui_contacts_community_select_group')}</p>
      )}
      {contacts.isLoading && <p role="status">{localize('com_ui_contacts_loading')}</p>}
      {contacts.isRechecking && (
        <p role="status">{communityText('com_ui_contacts_community_rechecking')}</p>
      )}
      {contacts.missing && (
        <p role="status">{communityText('com_ui_contacts_community_missing')}</p>
      )}
      {contacts.error && !contacts.missing && (
        <Alert variant="error">
          <p>{communityText('com_ui_contacts_community_error')}</p>
          <Button
            variant="outline"
            size="sm"
            disabled={contacts.isFetching || contacts.isSyncing}
            onClick={() => void contacts.retry()}
          >
            {localize('com_ui_contacts_retry')}
          </Button>
        </Alert>
      )}
      {contacts.readable && groupId.trim() && (
        <section className="border-border-light bg-surface-primary space-y-3 rounded-xl border p-4 sm:p-5">
          <h3 className="font-semibold">{communityText('com_ui_contacts_residents_title')}</h3>
          <p className="text-text-secondary text-sm">
            {communityText('com_ui_contacts_residents_help')}
          </p>
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              residents.search(unit);
            }}
          >
            <Input
              className="min-w-0 flex-1"
              aria-label={communityText('com_ui_contacts_residents_unit')}
              placeholder={communityText('com_ui_contacts_residents_unit')}
              maxLength={100}
              disabled={!residentLookupEnabled || residents.isSearching}
              value={unit}
              onChange={(event) => setResidentView({ scope, unit: event.target.value })}
            />
            <Button
              type="submit"
              variant="outline"
              disabled={!unit.trim() || !residentLookupEnabled || residents.isSearching}
            >
              {communityText('com_ui_contacts_residents_search')}
            </Button>
          </form>
          {residents.isSearching && (
            <p role="status">{communityText('com_ui_contacts_residents_searching')}</p>
          )}
          {residents.error && (
            <Alert variant="error">{communityText('com_ui_contacts_residents_error')}</Alert>
          )}
          {residentLookupEnabled && residents.data && residents.data.unitId === unit.trim() && (
            <>
              <p role="status" className="text-text-secondary text-sm">
                {communityText('com_ui_contacts_residents_bounded')} {residents.data.sourceLimit}
              </p>
              {residents.data.items.length === 0 && (
                <p>{communityText('com_ui_contacts_residents_empty')}</p>
              )}
              <ul className="space-y-2">
                {residents.data.items.map((item) => (
                  <li key={item.memberId} className="border-border-light border-b pb-2">
                    <span className="block">
                      {item.name ?? communityText('com_ui_contacts_community_not_provided')}
                    </span>
                    {item.phone && (
                      <span className="text-text-secondary block text-sm">{item.phone}</span>
                    )}
                    <span className="text-text-secondary block text-sm">
                      {[
                        item.isOwner && communityText('com_ui_contacts_residents_owner'),
                        item.isTenant && communityText('com_ui_contacts_residents_tenant'),
                      ]
                        .filter(Boolean)
                        .join(', ')}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
      {contacts.readable && groupId.trim() && !contacts.missing && (
        <section
          ref={managementPanel}
          className="border-border-light min-h-64 space-y-3 rounded-xl border p-4 sm:p-5"
          aria-busy={contacts.isFetching}
          style={
            !communityScopeVerified && managementPanelHeight.current > 0
              ? { minHeight: managementPanelHeight.current }
              : undefined
          }
        >
          <h3 className="font-semibold">
            {communityText('com_ui_contacts_community_management_title')}
          </h3>
          {communityScopeVerified && contacts.data ? (
            <>
              <p className="text-text-secondary text-sm">
                {communityText('com_ui_contacts_community_bounded')} {contacts.data.sourceLimit}
              </p>
              <p className="text-text-secondary text-xs">
                {localize('com_ui_contacts_read_at')}{' '}
                <time dateTime={contacts.data.sourceReadAt}>
                  {formatDisplayDateTime(new Date(contacts.data.sourceReadAt))}
                </time>
              </p>
              <Input
                role="searchbox"
                aria-label={communityText('com_ui_contacts_community_search')}
                placeholder={communityText('com_ui_contacts_community_search')}
                value={search}
                onChange={(event) =>
                  setView({
                    scope,
                    search: event.target.value,
                    selectedId: '',
                    profileRequestedId: '',
                  })
                }
              />
              {visible?.length === 0 && (
                <p role="status">
                  {communityText(
                    query
                      ? 'com_ui_contacts_community_no_results'
                      : 'com_ui_contacts_community_empty',
                  )}
                </p>
              )}
              <ul
                aria-label={communityText('com_ui_contacts_community_title')}
                className="max-h-96 space-y-1 overflow-y-auto"
              >
                {visible?.map((item) => (
                  <li key={item.leafUserId}>
                    <Button
                      variant={item.leafUserId === selectedId ? 'secondary' : 'row-action'}
                      size="row"
                      className="w-full justify-start text-left whitespace-normal"
                      aria-pressed={item.leafUserId === selectedId}
                      aria-controls={detailId}
                      onClick={() => {
                        contacts.assertCurrent();
                        setView({
                          ...view,
                          selectedId: item.leafUserId,
                          profileRequestedId: '',
                        });
                      }}
                    >
                      <span className="min-w-0 break-words">
                        <span className="block">
                          {item.legalName ?? localize('com_ui_contacts_name_unavailable')}
                        </span>
                        {item.email && (
                          <span className="text-text-secondary block text-sm font-normal">
                            {item.email}
                          </span>
                        )}
                        {item.phone && (
                          <span className="text-text-secondary block text-sm font-normal">
                            {item.phone}
                          </span>
                        )}
                        {item.roles.length > 0 && (
                          <span className="text-text-secondary block text-sm font-normal">
                            {item.roles.map((role) => role.name).join(', ')}
                          </span>
                        )}
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
              <div id={detailId} className="border-border-light space-y-3 border-t pt-4">
                {selected ? (
                  <>
                    <Button
                      variant="ghost"
                      onClick={() =>
                        setView({
                          ...view,
                          selectedId: '',
                          profileRequestedId: '',
                        })
                      }
                    >
                      {localize('com_ui_contacts_back')}
                    </Button>
                    <dl className="space-y-3 text-sm break-words">
                      {(
                        [
                          ['com_ui_contacts_community_legal_name', selected.legalName],
                          ['com_ui_contacts_community_email', selected.email],
                          ['com_ui_contacts_community_phone', selected.phone],
                        ] as const
                      ).map(([label, value]) => (
                        <div key={label}>
                          <dt className="text-text-secondary">{communityText(label)}</dt>
                          <dd>
                            {value ?? communityText('com_ui_contacts_community_not_provided')}
                          </dd>
                        </div>
                      ))}
                      <div>
                        <dt className="text-text-secondary">
                          {communityText('com_ui_contacts_community_roles')}
                        </dt>
                        <dd>
                          {selected.roles.length > 0
                            ? selected.roles.map((role) => role.name).join(', ')
                            : communityText('com_ui_contacts_community_no_roles')}
                        </dd>
                      </div>
                    </dl>
                    {!profile.readable ? (
                      <p role="status">
                        {communityText('com_ui_contacts_community_wiki_unavailable')}
                      </p>
                    ) : (
                      <div className="border-border-light space-y-3 border-t pt-3">
                        <Button
                          variant="outline"
                          onClick={() => {
                            contacts.assertCurrent();
                            if (profileRequested) profile.clear();
                            setView({
                              ...view,
                              profileRequestedId: profileRequested ? '' : selected.leafUserId,
                            });
                          }}
                        >
                          {communityText(
                            profileRequested
                              ? 'com_ui_contacts_community_wiki_hide'
                              : 'com_ui_contacts_community_wiki_view',
                          )}
                        </Button>
                        {profile.isLoading && (
                          <p role="status">
                            {communityText('com_ui_contacts_community_wiki_loading')}
                          </p>
                        )}
                        {profile.missing && (
                          <p role="status">
                            {communityText('com_ui_contacts_community_wiki_missing')}
                          </p>
                        )}
                        {profile.error && !profile.missing && (
                          <Alert variant="error">
                            <p>{communityText('com_ui_contacts_community_wiki_error')}</p>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={profile.isFetching}
                              onClick={() => void profile.retry()}
                            >
                              {localize('com_ui_contacts_retry')}
                            </Button>
                          </Alert>
                        )}
                        {profile.data && (
                          <div aria-label={communityText('com_ui_contacts_community_wiki_profile')}>
                            <p className="text-text-secondary text-xs">
                              {localize('com_ui_contacts_read_at')}{' '}
                              <time dateTime={profile.data.reference.sourceReadAt}>
                                {formatDisplayDateTime(
                                  new Date(profile.data.reference.sourceReadAt),
                                )}
                              </time>
                            </p>
                            <pre className="bg-surface-secondary max-h-96 overflow-auto rounded-md p-3 text-sm break-words whitespace-pre-wrap">
                              {profile.data.markdown}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-text-secondary text-sm">
                    {localize('com_ui_contacts_select_contact')}
                  </p>
                )}
              </div>
            </>
          ) : null}
        </section>
      )}
    </section>
  );
}
