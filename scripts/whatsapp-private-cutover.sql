-- Run with psql -X -v ON_ERROR_STOP=1 after deploying the capture cutoff.
-- Required variables: tenant, line, account, holder, prior_owner, phone, actor, revision.
-- Stop the RiverChat API during this maintenance transaction to fence in-flight writers.
-- Stop the receiver first. This script keeps the verified provider account and pairing.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TEMP TABLE private_cutover_input ON COMMIT DROP AS
SELECT :'tenant'::text tenant, :'line'::uuid line, :'account'::uuid account,
       :'holder'::text holder, :'prior_owner'::text prior_owner, :'phone'::text phone,
       :'actor'::text actor, :'revision'::int revision;

DO $cutover$
DECLARE
  target private_cutover_input%ROWTYPE;
  prior leaf_whatsapp.accounts%ROWTYPE;
  connection leaf_whatsapp.connections%ROWTYPE;
  archived_account text := gen_random_uuid()::text;
  audit uuid := gen_random_uuid();
  cutover_at timestamptz;
  title text;
  child regclass;
BEGIN
  SELECT * INTO STRICT target FROM private_cutover_input;
  IF btrim(target.actor) = '' THEN RAISE EXCEPTION 'Audit actor required'; END IF;

  SELECT COALESCE(NULLIF(btrim(l.display_name), ''), target.phone)
    INTO STRICT title
  FROM leaf_whatsapp_company.lines l
  JOIN leaf_whatsapp_company.number_user_assignments a USING (tenant_id,line_id)
  JOIN leaf_whatsapp_company.line_enrollments e USING (tenant_id,line_id)
  JOIN leaf_whatsapp_company.identity_generations g USING (tenant_id,line_id,generation)
  WHERE l.tenant_id=target.tenant AND l.line_id=target.line
    AND l.number_type='company' AND l.number_type_revision=target.revision
    AND a.user_id=target.holder AND e.account_id=target.account
    AND g.lifecycle='active' AND g.provider_account_reference=target.account::text
    AND g.e164_phone_number=target.phone AND e.expected_phone_number=target.phone
    AND NOT EXISTS (
      SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users o
      WHERE o.tenant_id=target.tenant AND o.platform_user_id=target.holder
    )
  FOR UPDATE OF l,a,e,g;

  SELECT * INTO STRICT connection FROM leaf_whatsapp.connections c
  WHERE c.tenant_id=target.tenant AND c.account_id=target.account
    AND c.river_user_id='company-line:' || target.line::text
    AND c.authenticated AND NOT c.desired_running
    AND (c.lease_until IS NULL OR c.lease_until <= clock_timestamp())
    AND c.qr_code IS NULL
  FOR UPDATE;

  SELECT * INTO STRICT prior FROM leaf_whatsapp.accounts a
  WHERE a.tenant_id=target.tenant AND a.account_id=target.account::text
    AND a.river_user_id=target.prior_owner AND a.source_account_ref=connection.store_path
    AND a.canonical_source_ref IS NOT NULL
  FOR UPDATE;

  -- Only the pre-cleaned case is eligible. A new write or surviving history aborts.
  IF EXISTS (SELECT 1 FROM leaf_whatsapp.messages WHERE tenant_id=target.tenant AND account_id=target.account::text)
     OR EXISTS (SELECT 1 FROM leaf_whatsapp.daily_summaries WHERE tenant_id=target.tenant AND account_id=target.account::text)
     OR EXISTS (SELECT 1 FROM leaf_contacts.interactions WHERE tenant_id=target.tenant AND account_id=target.account::text)
     OR EXISTS (SELECT 1 FROM leaf_whatsapp_company.messages WHERE tenant_id=target.tenant AND line_id=target.line)
     OR EXISTS (SELECT 1 FROM leaf_whatsapp_company.daily_summaries WHERE tenant_id=target.tenant AND line_id=target.line)
     OR EXISTS (SELECT 1 FROM leaf_whatsapp_company.analysis_work_items WHERE tenant_id=target.tenant AND line_id=target.line)
     OR EXISTS (SELECT 1 FROM leaf_whatsapp.manual_sends WHERE tenant_id=target.tenant AND account_id=target.account::text AND state='dispatching')
     OR EXISTS (SELECT 1 FROM leaf_whatsapp_company.project_lines WHERE tenant_id=target.tenant AND line_id=target.line AND enabled)
  THEN
    RAISE EXCEPTION 'Active work, project links or old message content remain';
  END IF;

  -- Assert the whole child-FK inventory before replacing the account. Unknown
  -- cascade paths must stop the operation, even if a later release adds them.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE contype='f' AND confrelid='leaf_whatsapp.accounts'::regclass
      AND conrelid NOT IN (
        'leaf_whatsapp.chats'::regclass,'leaf_whatsapp.messages'::regclass,
        'leaf_whatsapp.summary_preferences'::regclass,'leaf_whatsapp.daily_summaries'::regclass,
        'leaf_whatsapp.manual_sends'::regclass,'leaf_contacts.contacts'::regclass,
        'leaf_whatsapp.approved_replies'::regclass,'leaf_whatsapp.calls'::regclass,
        'leaf_whatsapp.call_sync_status'::regclass
      )
  ) THEN RAISE EXCEPTION 'Unknown WhatsApp account dependency'; END IF;

  -- Detached records remain with their old scope. The archive has no provider
  -- connection, registration or canonical file claim.
  INSERT INTO leaf_whatsapp.accounts
    (tenant_id,river_user_id,account_id,label,source_account_ref,settings,revision,source_cursor)
  VALUES (target.tenant,target.prior_owner,archived_account,prior.label,'archived:' || archived_account,
    prior.settings,prior.revision,prior.source_cursor);
  INSERT INTO leaf_whatsapp.chats
  SELECT (jsonb_populate_record(NULL::leaf_whatsapp.chats,
    to_jsonb(c) || jsonb_build_object('account_id',archived_account))).*
  FROM leaf_whatsapp.chats c
  WHERE c.tenant_id=target.tenant AND c.river_user_id=target.prior_owner AND c.account_id=target.account::text;
  FOREACH child IN ARRAY ARRAY[
    'leaf_whatsapp.preferences'::regclass,'leaf_whatsapp.summary_preferences'::regclass,
    'leaf_whatsapp.manual_sends'::regclass,'leaf_contacts.contacts'::regclass,
    'leaf_whatsapp.approved_replies'::regclass,'leaf_whatsapp.calls'::regclass,
    'leaf_whatsapp.call_sync_status'::regclass
  ] LOOP
    EXECUTE format('UPDATE %s SET account_id=$1 WHERE tenant_id=$2 AND river_user_id=$3 AND account_id=$4',child)
    USING archived_account,target.tenant,target.prior_owner,target.account::text;
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE contype='f' AND confrelid='leaf_whatsapp.chats'::regclass
      AND conrelid<>'leaf_whatsapp.preferences'::regclass
  ) THEN RAISE EXCEPTION 'Unknown WhatsApp chat dependency'; END IF;
  DELETE FROM leaf_whatsapp.accounts
  WHERE tenant_id=target.tenant AND river_user_id=target.prior_owner AND account_id=target.account::text;

  cutover_at := clock_timestamp();
  INSERT INTO leaf_whatsapp.accounts
    (tenant_id,river_user_id,account_id,label,source_account_ref,canonical_source_ref,settings,capture_not_before)
  VALUES (target.tenant,target.holder,target.account::text,title,connection.store_path,prior.canonical_source_ref,
    jsonb_build_object('mode','off','dailySummaryEnabled',false,'voiceTranscriptionEnabled',false,
      'summaryTime','22:00','timeZone',connection.time_zone),cutover_at);
  UPDATE leaf_whatsapp.connections
  SET river_user_id=target.holder,label=title,phase='stopped',lease_token=NULL,lease_until=NULL
  WHERE tenant_id=target.tenant AND account_id=target.account;
  UPDATE leaf_whatsapp_company.company_numbers SET enabled=false,revision=revision+1
  WHERE tenant_id=target.tenant AND line_id=target.line AND enabled;
  UPDATE leaf_whatsapp_company.line_policies
  SET receiving_enabled=false,daily_summary_enabled=false,summary_enabled_at=NULL,
      revision=revision+1,changed_by_user_id=target.actor,changed_at=cutover_at
  WHERE tenant_id=target.tenant AND line_id=target.line
    AND (receiving_enabled OR daily_summary_enabled);
  UPDATE leaf_whatsapp_company.lines
  SET number_type='private',number_type_revision=target.revision+1
  WHERE tenant_id=target.tenant AND line_id=target.line;

  INSERT INTO leaf_whatsapp_company.admin_audit_events
    (tenant_id,audit_id,action,resource_id,changed_by_user_id,reason,occurred_at)
  VALUES (target.tenant,audit,'number.type',target.line::text,target.actor,
    'Private cutover with a fresh message capture boundary',cutover_at);
  INSERT INTO leaf_whatsapp_company.number_type_events
    (tenant_id,audit_id,line_id,previous_number_type,number_type,revision)
  VALUES (target.tenant,audit,target.line,'company','private',target.revision+1);
  RAISE NOTICE 'Private cutover recorded at %; receiving remains stopped',cutover_at;
END
$cutover$;
COMMIT;
