import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, UserRound, X } from 'lucide-react';
import {
  Alert,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from '@librechat/client';
import type { PersonalContact, PersonalContactPoint } from 'librechat-data-provider';
import type { FormEvent } from 'react';
import type { TranslationKeys } from '~/hooks/useLocalize';
import {
  useCheckPersonalContactDuplicates,
  useCreatePersonalContact,
  useDeletePersonalContact,
  usePersonalContacts,
  usePersonalContactSourceImage,
  useUpdatePersonalContact,
} from '~/data-provider/Leaf/personalContacts';
import useLocalize from '~/hooks/useLocalize';

type Profile = Pick<
  PersonalContact,
  | 'displayName'
  | 'organization'
  | 'jobTitle'
  | 'phones'
  | 'emails'
  | 'addresses'
  | 'websites'
  | 'relationshipRoles'
>;

const emptyProfile = (): Profile => ({
  displayName: '',
  organization: '',
  jobTitle: '',
  phones: [],
  emails: [],
  addresses: [],
  websites: [],
  relationshipRoles: [],
});

function lines(values: PersonalContactPoint[]) {
  return values.map(({ label, value }) => (label ? `[${label}] ${value}` : value)).join('\n');
}

function points(value: string): PersonalContactPoint[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((entry) => {
      const labeled = /^\[([^\]]+)\]\s+(.+)$/.exec(entry);
      return labeled ? { label: labeled[1], value: labeled[2] } : { value: entry };
    });
}

function PersonalContactCardPhoto({
  userId,
  contact,
}: {
  userId: string;
  contact: PersonalContact;
}) {
  const localize = useLocalize();
  const photo = usePersonalContactSourceImage(userId, contact.id, contact.sourceImage?.mimeType);
  const [imageUrl, setImageUrl] = useState<string>();
  useEffect(() => {
    if (!photo.data) {
      setImageUrl(undefined);
      return;
    }
    const url = URL.createObjectURL(photo.data);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photo.data]);

  return (
    <figure className="mt-6">
      <figcaption className="mb-2 text-sm font-medium">
        {localize('com_ui_contacts_personal_original_card')}
      </figcaption>
      {photo.isLoading && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_contacts_personal_image_loading')}
        </p>
      )}
      {photo.error && (
        <Alert variant="error">
          <p>{localize('com_ui_contacts_personal_image_error')}</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => void photo.refetch()}>
            {localize('com_ui_contacts_retry')}
          </Button>
        </Alert>
      )}
      {imageUrl && (
        <img
          src={imageUrl}
          alt={localize('com_ui_contacts_personal_original_card')}
          className="border-border-light max-h-96 w-full rounded-md border object-contain"
        />
      )}
    </figure>
  );
}

function ContactEditor({
  open,
  contact,
  saving,
  onClose,
  onSave,
}: {
  open: boolean;
  contact?: PersonalContact;
  saving: boolean;
  onClose: () => void;
  onSave: (profile: Profile) => Promise<boolean | void>;
}) {
  const localize = useLocalize();
  const [profile, setProfile] = useState<Profile>(() =>
    contact
      ? {
          displayName: contact.displayName,
          organization: contact.organization ?? '',
          jobTitle: contact.jobTitle ?? '',
          phones: contact.phones,
          emails: contact.emails,
          addresses: contact.addresses,
          websites: contact.websites,
          relationshipRoles: contact.relationshipRoles,
        }
      : emptyProfile(),
  );
  const [error, setError] = useState(false);
  const set = <K extends keyof Profile>(key: K, value: Profile[K]) =>
    setProfile((current) => ({ ...current, [key]: value }));
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(false);
    try {
      const saved = await onSave({
        ...profile,
        displayName: profile.displayName.trim(),
        organization: profile.organization?.trim() || undefined,
        jobTitle: profile.jobTitle?.trim() || undefined,
        relationshipRoles: profile.relationshipRoles.map((role) => role.trim()).filter(Boolean),
      });
      if (saved === false) return;
      onClose();
    } catch {
      setError(true);
    }
  };
  const field = (
    key: string,
    labelKey: TranslationKeys,
    value: string,
    onChange: (value: string) => void,
    multiline = false,
  ) => (
    <div className="space-y-1" key={key}>
      <Label htmlFor={`personal-contact-${key}`}>{localize(labelKey)}</Label>
      {multiline ? (
        <Textarea
          id={`personal-contact-${key}`}
          value={value}
          rows={2}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          id={`personal-contact-${key}`}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto" aria-describedby={undefined}>
        <DialogTitle>
          {localize(contact ? 'com_ui_contacts_personal_edit' : 'com_ui_contacts_personal_add')}
        </DialogTitle>
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          {field('name', 'com_ui_contacts_personal_name', profile.displayName, (value) =>
            set('displayName', value),
          )}
          {field(
            'organization',
            'com_ui_contacts_personal_organization',
            profile.organization ?? '',
            (value) => set('organization', value),
          )}
          {field(
            'job-title',
            'com_ui_contacts_personal_job_title',
            profile.jobTitle ?? '',
            (value) => set('jobTitle', value),
          )}
          {field(
            'phones',
            'com_ui_contacts_personal_phones',
            lines(profile.phones),
            (value) => set('phones', points(value)),
            true,
          )}
          {field(
            'emails',
            'com_ui_contacts_personal_emails',
            lines(profile.emails),
            (value) => set('emails', points(value)),
            true,
          )}
          {field(
            'addresses',
            'com_ui_contacts_personal_addresses',
            lines(profile.addresses),
            (value) => set('addresses', points(value)),
            true,
          )}
          {field(
            'websites',
            'com_ui_contacts_personal_websites',
            lines(profile.websites),
            (value) => set('websites', points(value)),
            true,
          )}
          {field(
            'roles',
            'com_ui_contacts_personal_roles',
            profile.relationshipRoles.join(', '),
            (value) =>
              set(
                'relationshipRoles',
                value
                  .split(',')
                  .map((role) => role.trim())
                  .filter(Boolean),
              ),
          )}
          <p className="text-text-secondary text-sm">
            {localize('com_ui_contacts_personal_role_help')}
          </p>
          {error && (
            <Alert variant="error">{localize('com_ui_contacts_personal_save_error')}</Alert>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              {localize('com_ui_contacts_personal_cancel')}
            </Button>
            <Button type="submit" disabled={saving || !profile.displayName.trim()}>
              {localize(
                saving ? 'com_ui_contacts_personal_saving' : 'com_ui_contacts_personal_save',
              )}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function PersonalContacts({ userId }: { userId: string }) {
  const localize = useLocalize();
  const [search, setSearch] = useState('');
  const [source, setSource] = useState<'all' | 'manual' | 'business_card'>('all');
  const [selectedId, setSelectedId] = useState('');
  const [editor, setEditor] = useState<'new' | PersonalContact | null>(null);
  const [actionError, setActionError] = useState(false);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const contactRows = useRef(new Map<string, HTMLButtonElement>());
  const contacts = usePersonalContacts(userId, search);
  const create = useCreatePersonalContact(userId);
  const duplicateCheck = useCheckPersonalContactDuplicates(userId);
  const update = useUpdatePersonalContact(userId);
  const remove = useDeletePersonalContact(userId);
  const items = useMemo(
    () => (contacts.items ?? []).filter((item) => source === 'all' || item.sourceKind === source),
    [contacts.items, source],
  );
  const selected = items.find((item) => item.id === selectedId);
  const saving =
    create.isLoading || update.isLoading || remove.isLoading || duplicateCheck.isLoading;
  const save = async (profile: Profile): Promise<boolean> => {
    contacts.assertCurrent();
    if (editor && editor !== 'new') {
      await update.mutateAsync({
        contactId: editor.id,
        patch: {
          ...profile,
          organization: profile.organization?.trim() || null,
          jobTitle: profile.jobTitle?.trim() || null,
          relationshipRoles: profile.relationshipRoles.map((role) => role.trim()).filter(Boolean),
        },
      });
      return true;
    }
    const duplicates = await duplicateCheck.mutateAsync({
      phones: profile.phones,
      emails: profile.emails,
    });
    if (
      duplicates.matches.length > 0 &&
      !window.confirm(
        `${localize('com_ui_contacts_personal_duplicate_warning')}\n${duplicates.matches
          .map((match) => match.displayName)
          .join('\n')}`,
      )
    ) {
      return false;
    }
    await create.mutateAsync({ ...profile, sourceKind: 'manual' });
    return true;
  };
  return (
    <main className="bg-surface-primary text-text-primary flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="border-border-light flex flex-wrap items-center gap-2 border-b p-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Search aria-hidden="true" className="text-text-secondary size-4 shrink-0" />
          <Input
            role="searchbox"
            aria-label={localize('com_ui_contacts_personal_search')}
            placeholder={localize('com_ui_contacts_personal_search')}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setSelectedId('');
            }}
          />
          {search && (
            <Button
              variant="section-action"
              size="icon-xs"
              aria-label={localize('com_ui_contacts_clear_search')}
              onClick={() => setSearch('')}
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="personal-contact-source" className="sr-only">
            {localize('com_ui_contacts_source')}
          </Label>
          <Select
            value={source}
            onValueChange={(value) => {
              setSource(value as typeof source);
              setSelectedId('');
            }}
          >
            <SelectTrigger id="personal-contact-source" className="min-w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="all">{localize('com_ui_contacts_source_all')}</SelectItem>
              <SelectItem value="manual">{localize('com_ui_contacts_source_manual')}</SelectItem>
              <SelectItem value="business_card">
                {localize('com_ui_contacts_source_business_card')}
              </SelectItem>
            </SelectContent>
          </Select>
          <Button disabled={!create.canCreate || !contacts.active} onClick={() => setEditor('new')}>
            {localize('com_ui_contacts_personal_add')}
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <section
          aria-label={localize('com_ui_contacts_personal_list')}
          className="border-border-light min-w-0 border-b"
        >
          {actionError && (
            <Alert variant="error" className="m-4">
              {localize('com_ui_contacts_personal_save_error')}
            </Alert>
          )}
          {!contacts.active && (
            <p role="alert" className="p-4">
              {localize('com_ui_contacts_session_locked')}
            </p>
          )}
          {contacts.isLoading && (
            <p role="status" className="text-text-secondary p-4 text-sm">
              {localize('com_ui_contacts_loading')}
            </p>
          )}
          {contacts.error && !contacts.isLoading && (
            <Alert variant="error" className="m-4">
              <p>{localize('com_ui_contacts_personal_load_error')}</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-2"
                onClick={() => void contacts.refetch()}
              >
                {localize('com_ui_contacts_retry')}
              </Button>
            </Alert>
          )}
          {!contacts.isLoading && !contacts.error && items.length === 0 && (
            <p role="status" className="text-text-secondary p-4 text-sm">
              {localize(
                search.trim()
                  ? 'com_ui_contacts_personal_no_results'
                  : 'com_ui_contacts_personal_empty',
              )}
            </p>
          )}
          <ul className="space-y-1 p-2">
            {items.map((contact) => (
              <li key={contact.id}>
                <Button
                  ref={(node) => {
                    if (node) contactRows.current.set(contact.id, node);
                    else contactRows.current.delete(contact.id);
                  }}
                  variant={selectedId === contact.id ? 'secondary' : 'row-action'}
                  size="row"
                  className="w-full justify-start text-left whitespace-normal"
                  aria-pressed={selectedId === contact.id}
                  onClick={() => {
                    contacts.assertCurrent();
                    setSelectedId(contact.id);
                    window.requestAnimationFrame(() => detailHeading.current?.focus());
                  }}
                >
                  <UserRound aria-hidden="true" className="text-text-secondary size-5 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words">{contact.displayName}</span>
                    {contact.organization && (
                      <span className="text-text-secondary block text-xs font-normal">
                        {contact.organization}
                      </span>
                    )}
                    <span className="text-text-secondary block text-xs font-normal">
                      {localize(
                        contact.sourceKind === 'business_card'
                          ? 'com_ui_contacts_source_business_card'
                          : 'com_ui_contacts_source_manual',
                      )}
                    </span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
          {contacts.hasNextPage && !contacts.error && (
            <div className="p-4">
              <Button
                variant="outline"
                disabled={contacts.isFetchingNextPage}
                onClick={() => void contacts.fetchNextPage()}
              >
                {localize(
                  contacts.isFetchingNextPage
                    ? 'com_ui_contacts_loading'
                    : 'com_ui_contacts_personal_more',
                )}
              </Button>
            </div>
          )}
        </section>
        <section
          aria-label={localize('com_ui_contacts_personal_details')}
          className="min-w-0 space-y-4 p-4 sm:p-6"
        >
          {selected ? (
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setSelectedId('');
                  window.requestAnimationFrame(() => contactRows.current.get(selected.id)?.focus());
                }}
              >
                {localize('com_ui_contacts_back')}
              </Button>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 ref={detailHeading} tabIndex={-1} className="text-lg font-semibold">
                    {selected.displayName}
                  </h2>
                  <p className="text-text-secondary text-sm">
                    {localize('com_ui_contacts_personal_created_at')}{' '}
                    <time dateTime={selected.createdAt}>
                      {new Date(selected.createdAt).toLocaleDateString()}
                    </time>
                  </p>
                  {selected.jobTitle && <p className="text-text-secondary">{selected.jobTitle}</p>}
                  {selected.organization && (
                    <p className="text-text-secondary">{selected.organization}</p>
                  )}
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={!update.canUpdate}
                    onClick={() => setEditor(selected)}
                  >
                    {localize('com_ui_contacts_personal_edit')}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={remove.isLoading || !remove.canDelete}
                    onClick={() => {
                      if (!window.confirm(localize('com_ui_contacts_personal_delete_confirm')))
                        return;
                      setActionError(false);
                      void remove
                        .mutateAsync(selected.id)
                        .then(() => setSelectedId(''))
                        .catch(() => setActionError(true));
                    }}
                  >
                    {localize('com_ui_contacts_personal_delete')}
                  </Button>
                </div>
              </div>
              {selected.sourceImage && (
                <PersonalContactCardPhoto userId={userId} contact={selected} />
              )}
              <dl className="mt-5 grid gap-4 sm:grid-cols-2">
                {(
                  [
                    ['com_ui_contacts_personal_phones', selected.phones],
                    ['com_ui_contacts_personal_emails', selected.emails],
                    ['com_ui_contacts_personal_addresses', selected.addresses],
                    ['com_ui_contacts_personal_websites', selected.websites],
                  ] as const
                ).map(([label, values]) => (
                  <div key={label}>
                    <dt className="text-text-secondary text-sm">{localize(label)}</dt>
                    <dd className="mt-1 space-y-1 break-words">
                      {values.length ? (
                        values.map(({ label: pointLabel, value }) => (
                          <div key={`${pointLabel ?? ''}:${value}`}>
                            {pointLabel ? `${pointLabel}: ` : ''}
                            {value}
                          </div>
                        ))
                      ) : (
                        <span className="text-text-secondary">
                          {localize('com_ui_contacts_personal_not_provided')}
                        </span>
                      )}
                    </dd>
                  </div>
                ))}
                <div>
                  <dt className="text-text-secondary text-sm">
                    {localize('com_ui_contacts_personal_roles')}
                  </dt>
                  <dd className="mt-1">
                    {selected.relationshipRoles.join(', ') ||
                      localize('com_ui_contacts_personal_not_provided')}
                  </dd>
                </div>
                <div>
                  <dt className="text-text-secondary text-sm">
                    {localize('com_ui_contacts_source')}
                  </dt>
                  <dd className="mt-1">
                    {localize(
                      selected.sourceKind === 'business_card'
                        ? 'com_ui_contacts_source_business_card'
                        : 'com_ui_contacts_source_manual',
                    )}
                  </dd>
                </div>
              </dl>
            </>
          ) : (
            <p className="text-text-secondary text-sm">
              {localize('com_ui_contacts_select_contact')}
            </p>
          )}
        </section>
      </div>
      <ContactEditor
        key={editor === 'new' ? 'new' : (editor?.id ?? 'closed')}
        open={editor !== null}
        contact={editor && editor !== 'new' ? editor : undefined}
        saving={saving}
        onClose={() => setEditor(null)}
        onSave={save}
      />
    </main>
  );
}
