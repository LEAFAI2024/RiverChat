# LEAF report-generation tool

`leaf_generate_report` is installed on authenticated LEAF assistant requests only when
`LEAF_WORK_ASSISTANT_TOOLS=true`, `LEAF_ALL_MCP_TOOLS=true`, `LEAF_WORK_MCP_URL` and
`LEAF_REPORT_GENERATION_URL` plus `LEAF_REPORT_GENERATION_TOKEN` are configured. The report
service URL must use HTTPS and its token must be at least 32 characters. The tool checks the
current user's work-order read right and Group membership before sending a report request. The user
supplies the inclusive date range; the tool creates one report job, polls only that job, and returns
Markdown content with signed PDF and Markdown links after success. It does not retry job creation.

The report service must be deployed with `REPORT_API_TOKEN` and
`REPORT_ARTIFACT_SIGNING_SECRET` (each at least 32 characters). Job creation, listing and status
polling require bearer authentication. Artifact URLs are short-lived signed links; the MCP fetches
Markdown during the authorized request and returns the links for both output formats. Do not point
the MCP at the legacy unauthenticated test service: it does not implement this authenticated
contract. Configure the MCP URL and token only after the secured report-service version is deployed.
