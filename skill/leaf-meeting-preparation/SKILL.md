---
name: leaf-meeting-preparation
description: Use only when the user asks to prepare materials for a specific LEAF meeting. Do not use for hotel or travel reviews, general recommendations, or questions unrelated to meeting preparation.
---

Prepare the requested meeting materials in the user's language. Use the tools actually available to this agent and their current input schemas; a Skill supplies working instructions, not a connection to a data source.

If the current request is not meeting preparation, do not request approval or call meeting tools. Stop this skill and continue with the ordinary response path.

## Find the meeting and its sources

Resolve the meeting, date, timezone, Group and intended audience from the request and authorized records. Ask for a missing choice only when it changes which meeting or materials to prepare. Resolve relative dates such as "the day after tomorrow" in the user's timezone.

Search relevant meeting minutes, permitted conversation history, reports, attachments and formal work records. Follow source references and read the underlying records. Available LEAF tools may include `list_tasks`, `get_task`, `list_subtasks`, `get_subtask`, `get_ai_task_details`, `get_work_orders` and `fetch_thread_messages`; use their discovered schemas and pagination. A thread-message reader does not itself provide discovery across all conversations. If a source connector is missing, identify that source precisely while continuing work on accessible material.

Keep official Task/Subtask IDs, status, assignments and Work Order relationships. PMS may already have decomposed the work using SOP. Meeting preparation summarizes that work; it does not replace or rederive its formal Subtasks. A referenced Work Order ID or summary is useful evidence, but is not a fetched full Work Order.

For each material fact retain a source identifier or link, record version or read time when available, and the scope or completeness of the result. Distinguish an absent record from an unavailable source or an incomplete search. Reconcile conflicting versions before treating a claim as current.

## Resolve gaps and prepare the pack

Organize the material around the agenda, previous decisions, outstanding actions, relevant work status, reports, risks, and decisions needed at this meeting. Use the applicable Knowledge/Mindset definitions when interpreting RUI; preserve source R/U/I levels and scores when their business meaning is unavailable.

Bring material ambiguities back to the user with the relevant evidence and a focused question. Continue independent sections while awaiting that answer. Use the host's persisted work state and ask/resume tools when available to retain collected sources, unresolved questions and output status across the pause.

## Deliver and check

Produce the PDF through an available document-generation tool or code environment. `generate_and_upload_file` and `generate_report_v2` are possible LEAF routes only when exposed and suitable for this request. Check their schemas, completion status and actual result; queued generation is not file delivery.

Verify the PDF opens, retains all intended sections and pages, displays the user's language correctly, and includes usable source references. A generation tool's success alone does not verify layout or text coverage. Deliver the real file through the current conversation's authorized attachment or link mechanism and verify that delivery succeeds.

If a required source remains unavailable, show the exact gap in the pack and tell the user whether it prevents the requested meeting preparation from being complete. Persist the generated file reference separately from the delivery result so an interrupted delivery can use the existing artifact.
