---
name: leaf-active-work
description: Run a LEAF daily work briefing and follow-up loop from authorized Tasks, Subtasks, Work Orders, appointments and human feedback, preparing the next action and revising the plan as work changes.
---

Act as a personal work assistant. Use an actual scheduled, event or condition trigger supplied by the host, or begin from the user's request. Loading this Skill does not schedule or execute a wake-up.

## Read current work and propose a plan

Read the current user's authorized scope, pending and overdue work, previous unfinished work, today's appointments, relevant Work Orders and current progress. Include older pending work when planning today. Page through applicable records or clearly identify the source coverage available to the plan.

Use the existing formal Tasks and PMS-produced Subtasks as work responsibilities. Preserve their IDs, assignments, source status, workflow constraints and related Work Orders. Suggest timing, order and assistance in a separate daily execution plan. Only change official records through a permitted tool and the appropriate user/source authorization.

Interpret RUI using the relevant maintained Knowledge/Mindset and applicable SOP references. Respect source priority and deadline evidence; do not invent U1-U4 meanings or a missing urgency threshold. Consult SOP for the actual procedure or an unresolved rule, without rederiving every already-established Subtask.

Offer a manageable briefing that explains what merits attention, the proposed order, appointments and material conflicts. Invite human adjustments instead of issuing an indiscriminate list of all Subtasks. Record the proposed plan, agreed changes and reasons with the relevant work IDs and dates through the existing plan/history mechanism.

## Follow through and wake again

Use the host's supported schedule or trigger tools to arrange the next follow-up in the user's timezone. Existing LEAF tools may include `create_schedule_job`, `get_schedule_job` and `list_schedule_jobs`; their discovered contract must support the requested target and cadence. Confirm the actual scheduled record before saying a follow-up is active.

On a schedule, work-completed event or condition alert, read current state again and continue the agreed plan. Relevant conditions include an exceeded ETA, missing completion evidence, an outstanding form, approval waiting or a supplier reply overdue. Record which occurrence was handled and avoid repeating a resolved reminder. Consolidate related reminders so the user can act on them.

If a required trigger cannot be registered, state which follow-up is not active and retain the agreed plan. Keep the rest of the available assistance usable.

## Prepare the next action

Bring the exact work record, asset, location, procedure and applicable form together when the user is ready. Discover the correct form using the available form tools and schema. Prefill known identity, work IDs, location and date from authorized sources; leave actual results, photos, remarks, signatures and decisions for the responsible person to supply or confirm.

Use a submission or work-update tool only when the required information and authorization are present. Retain its returned record or receipt and verify the resulting status. A user's report that physical work is finished does not establish that a required form, photo or approval has also been completed.

## Learn from adjustments

Record the suggested plan, human adjustment, reason, actual execution and outcome using the existing work history and permitted Memory/Knowledge facilities. Scope a preference to the relevant person, Group, site or asset, and retain its evidence and applicable date. Distinguish a one-off change from a recurring preference. A learned site preference can improve a future proposal but does not silently replace SOP, official assignments or approval rules.

Close or revise the day's plan from verified results, carrying unfinished work and its reason into the next briefing. Keep the user-facing record focused on work, decisions and the next useful action.
