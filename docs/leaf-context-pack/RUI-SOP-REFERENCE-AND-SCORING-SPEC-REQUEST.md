# LEAF Task SOP References and R/U/I Scoring Definition

**Purpose:** Request for the LEAF/GNS source owner to confirm and standardize the SOP references and R/U/I scoring fields returned with Tasks.

**Status:** Draft for source-owner confirmation. This document provides a format and evidence request; it does not establish or approve scoring values.

**Scope:** Task, Subtask, and Work Order source records, initially Group 764 (Hillcrest). References and rules must remain scoped to the applicable Group/Project.

## 1. Why this confirmation is needed

PMS Tasks have already been analyzed and divided according to SOPs. RiverChat should normally execute, remind, track, and coordinate those Tasks rather than re-read every SOP for every chat. When a Task is ambiguous, exceptional, or high risk, RiverChat needs an exact reference to the governing document and clause so it can retrieve only the relevant passage.

Current Task data contains SOP-like references, but they are not consistently represented as separate document code, document version, and clause fields. The R/U/I formula and score definitions also need one authoritative, versioned definition that can be reviewed and compared over time.

## 2. Evidence currently available

These observations come from the bounded Hillcrest Task export fetched on 2026-09-29. They describe that export only and do not prove that the current live PMS payload has the same values.

- The export contains 100 Tasks. `sop_reference` is non-empty on all 100; `matched_sop_code` is non-empty on 93.
- A text scan found version-like tokens in 65 Task references and clause-like identifiers in 13. These are indicators, not a field-validation result.
- `sop_files` was null in the inspected Task sample; the export does not establish that it is a populated, canonical file list.
- Task 2060 references files named `2.3-Hillcrest-Complaint-Work-Order-V1.1.md`, `1.25-APP-A-Task-and-Work-Order-Category-Classification-Matrix-V1.0.md`, and `2.12-Incident-Emergency-Response-Management-V1.4.md`. These references name document versions but do not identify clause numbers. Its `matched_sop_code` is `MSS-07`.
- Task 1902 contains clause-like references including `3.9.7.2A.1`, `3.9.7.2A.2`, `3.6.2.3.5`, `C.2.9.1`, and `C.2.10.1`; these references do not identify document versions. Its `matched_sop_code` is `3.9.7.2A.2`.
- The local source-owner review defines `matched_sop_code` as the code selected by the R/U/I assessment, not the SOP document version. `rui_assessment_version` identifies the assessment generator/schema version, not a document version. Production deployment of that exact local definition has not been verified.

A separate read-only Wiki manifest report for Group 764 on 2026-10-26 reported these documents and versions:

| Document label | Reported version | Reported bytes |
|---|---:|---:|
| SOP 1.25 | V1.5 | 13,546 |
| STD01 | V1.1 | 6,678 |
| APP-A | V1.1 | 68,171 |

The manifest report did not include the file paths in the handoff. The source owner must provide each canonical Wiki path and confirm the document header, release status, and effective date. The historical Task 2060 reference names APP-A V1.0 while the later manifest report says APP-A V1.1. Confirm whether the Task remains pinned to V1.0 as its analysis basis or needs re-evaluation; do not silently rewrite historical Task references.

## 3. Required document identity and version metadata

For each governing document, provide one canonical record with all fields below. Copy values from the released Wiki document and its metadata; do not infer them from the filename.

| Field | Required format | Instruction |
|---|---|---|
| `document_code` | Stable exact code | Copy the official code from the document header. Do not substitute a category code. |
| `document_title` | Exact title | Copy the official title. |
| `document_version` | `V` + numeric version, e.g. `V1.5` | Never use an unversioned title as the version. |
| `document_type` | Controlled value | `SOP`, `STANDARD`, `APPENDIX`, or another source-owner-approved type. |
| `group_id` / `project_id` | Stable source IDs | Identify applicability. State explicitly if the source is shared/global. |
| `wiki_path` | Exact canonical path returned by Wiki | Do not guess or use a display-only path. |
| `source_status` | `Draft`, `InReview`, `Released`, `Withdrawn`, or approved equivalent | Only a released version may be nominated as active policy. |
| `effective_from` | ISO 8601 date/timestamp with timezone, or `null` | Do not infer from upload time. |
| `effective_to` | ISO 8601 date/timestamp, or `null` | Preserve the source value. |
| `published_at` | ISO 8601 timestamp with timezone, or `null` | Distinguish publication from effective date. |
| `supersedes` | Exact document code and version, or `null` | Name the version this document replaces. |
| `content_sha1` | 40 lowercase hex characters from Wiki manifest/read bytes | Preserve the source-provided SHA1. |
| `content_sha256` | 64 lowercase hex characters over exact downloaded bytes | Locally computed integrity value; do not label it as a Wiki value. |
| `owner` | Responsible department/role | State who confirms meaning and releases changes. |

## 4. Required clause citation syntax

Each Task reference must point to one document version and one or more exact clause identifiers. Use this canonical display syntax:

```text
<document_code>@<document_version> §<clause_id>
```

For multiple clauses in the same document, list each clause explicitly. Use a range only when the source owner confirms its meaning. Do not use a document title or category code as a substitute for a clause.

**Format-only example. Replace these illustrative codes and clauses with values from the released document:**

```text
SOP-2.3-HC@V1.1 §4.2.1
SOP-1.25-APP-A@V1.1 §A.3.2
```

If a source has no numbered clause, the source owner must define a stable heading/anchor format and confirm that it is unique within that document version. Do not invent clause numbers from paragraph positions.

## 5. Required Task payload representation

Keep raw source fields for audit and add or normalize a structured reference array. A Task can cite multiple documents and clauses.

```json
{
  "task_id": "2060",
  "group_id": "764",
  "matched_sop_code": "MSS-07",
  "rui_assessment_version": "4.2.8-v1.7-task-capture",
  "sop_reference_raw": "<preserve exact PMS source value>",
  "sop_references": [
    {
      "document_code": "<official code from released document>",
      "document_title": "<exact title>",
      "document_version": "V1.1",
      "wiki_path": "<exact canonical Wiki path>",
      "clause_ids": ["4.2.1"],
      "reference_role": "execution_procedure",
      "source_status": "Released",
      "effective_from": "<ISO 8601 or null>",
      "content_sha1": "<manifest SHA1>",
      "content_sha256": "<hash of exact bytes>",
      "scope": { "group_id": "764", "project_id": "<stable ID or null>" }
    }
  ]
}
```

`reference_role` should use a short controlled vocabulary such as `classification`, `scoring_formula`, `execution_procedure`, `communication`, or `exception_escalation`; the source owner must approve the vocabulary. Do not overload `matched_sop_code` with a document code, version, or clause number.

### Field distinctions

- `matched_sop_code`: R/U/I-selected category/code, according to the local source definition. Confirm the deployed source definition and provide the authoritative code list and mappings.
- `sop_references`: version-pinned document and clause citations used for the Task.
- `sop_files`: if retained, define whether it contains canonical paths, document IDs, or another value. It must not duplicate an undocumented free-form `sop_reference`.
- `rui_assessment_version`: assessment implementation/schema version. It is not an SOP version and must not be displayed as one.
- `sop_reference_raw`: exact original value for backward traceability; preserve it when normalizing.

## 6. Required R/U/I scoring definition

Provide the complete, approved definition for each factor and the final score. Values that have not been verified are intentionally left as required inputs.

| Required item | Official value to provide |
|---|---|
| Indicator name and expansion | Confirm whether the official indicator is `R/U/I` or another term. Do not mix `IUI` and `RUI` unless the owner confirms they mean the same metric. |
| R definition | Exact meaning, evidence considered, and exclusions. |
| U definition | Exact meaning, evidence considered, and exclusions. |
| I definition | Exact meaning, evidence considered, and exclusions. |
| Factor scale | Every allowed value, label, and observable decision anchor for R, U, and I; include minimum and maximum. |
| Formula | Exact formula, including weights, multipliers, constants, and parentheses. Cite the controlling document/version/clause. |
| Score range | Minimum and maximum final score and whether the range is inclusive. |
| Rounding | Decimal precision and rounding method. |
| Missing/uncertain evidence | Handling for null, conflicting, or insufficient evidence. State whether scoring is withheld or provisional. |
| Override rules | Who may override, allowed reasons, required evidence, and audit fields. |
| Decision bands | Exact thresholds and the action/reminder/escalation associated with each band. |
| Examples | Approved worked examples for low, medium, and high cases, showing inputs, arithmetic, output, and citations. |
| Version metadata | Scoring-definition ID/version, status, effective dates, owner, approver, and superseded version. |

### Machine-readable scoring template

This is a schema-shaped template only. Bracketed values are required inputs; do not activate a score or formula until the source owner fills and approves them.

```json
{
  "metric_id": "RUI",
  "metric_version": "<required>",
  "status": "Draft",
  "scope": { "group_id": "764", "project_id": "<required or null>" },
  "source_references": [
    {
      "document_code": "<required>",
      "document_version": "<required>",
      "clause_ids": ["<required>"],
      "wiki_path": "<required>",
      "content_sha256": "<required>"
    }
  ],
  "factors": {
    "R": { "definition": "<required>", "scale": [{ "score": "<required>", "anchor": "<required>" }] },
    "U": { "definition": "<required>", "scale": [{ "score": "<required>", "anchor": "<required>" }] },
    "I": { "definition": "<required>", "scale": [{ "score": "<required>", "anchor": "<required>" }] }
  },
  "formula": "<exact approved expression>",
  "rounding": "<exact approved rule>",
  "score_range": { "min": "<required>", "max": "<required>" },
  "decision_bands": [
    { "min": "<required>", "max": "<required>", "label": "<required>", "action": "<required>" }
  ],
  "missing_evidence_rule": "<required>",
  "effective_from": "<ISO 8601 or null>",
  "effective_to": null,
  "approved_by": "<required before activation>",
  "approved_at": "<ISO 8601 required before activation>"
}
```

## 7. Version and change-management rules

1. A Task citation pins an exact document version and clause. A bare reference such as `SOP 1.25`, `APP-A`, or `§2.3` is incomplete.
2. A new Wiki file version creates a new source revision. It does not silently rewrite the reference or scoring basis on existing Tasks.
3. New source revisions are candidates until the document owner confirms release status, scope, effective date, and the change from the previous revision.
4. If a Task was analyzed under an older source version, preserve that original reference. State whether the Task needs re-evaluation; do not automatically rescore historical work.
5. A formula change creates a new scoring-definition version, even if the related SOP filename stays the same. Each score record must identify the exact scoring-definition version used.
6. Keep the original source payload and normalized references so discrepancies can be traced back to PMS.

## 8. Required response from the source owner

Please return the following as one reviewed package:

1. Canonical Wiki path, exact document code/title/version/status/effective dates/content hash for SOP 1.25, STD01, and APP-A in Group 764.
2. Confirmation of the APP-A V1.0 references in historical Tasks versus the manifest-reported APP-A V1.1, including whether those Tasks remain pinned to V1.0 or need re-evaluation.
3. Approved meanings, scale anchors, exact formula, score range, rounding, missing-evidence handling, thresholds, and worked examples for R/U/I.
4. Official semantics and code-list mapping for `matched_sop_code`; confirmation that `rui_assessment_version` is an assessment implementation/schema version.
5. One current, sanitized Task example demonstrating the structured `sop_references` shape and one worked R/U/I score example. Remove personal data and unrelated source content.
6. Confirmation of Group/Project scope and which role/department owns future document and scoring-definition changes.

## 9. Acceptance checklist

- [ ] Every cited source has exact code, title, version, canonical Wiki path, release status, and scope.
- [ ] Every clause citation resolves within that exact document version.
- [ ] `matched_sop_code`, document version, clause ID, and assessment implementation version are distinct fields.
- [ ] R/U/I expansion, factor definitions, scale anchors, formula, score range, rounding, exceptions, and thresholds are fully specified and approved.
- [ ] Historical Task references are preserved; version changes do not silently rewrite prior analysis.
- [ ] A sanitized Task example and worked score example can be independently reproduced.
- [ ] No Draft or InReview document is presented as the active released rule.

**Until these checks are complete, this document is a request for authoritative data, not an approved scoring policy.**
