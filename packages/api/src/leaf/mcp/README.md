# LEAF report-generation tool

`leaf_generate_report` is installed on authenticated LEAF assistant requests only when
`LEAF_WORK_ASSISTANT_TOOLS=true`, `LEAF_ALL_MCP_TOOLS=true`, `LEAF_WORK_MCP_URL` and
`LEAF_REPORT_GENERATION_URL` and `LEAF_REPORT_GENERATION_TOKEN` are configured.
The production report service URL must use HTTPS and its token must be at least 32 characters. The tool checks the
current user's work-order read right and Group membership before sending a report request. The user
supplies an explicit report type and inclusive date range. Supported production types are
`ai_manager_daily_operations_report`, `ai_manager_weekly_operations_report`,
`hillcrest_monthly_management_summary`, and `hillcrest_monthly_complete_operations_report`.
Hillcrest monthly reports require Group 764 and an exact calendar month. The tool creates one
report job with that explicit type, polls only that job, and returns Markdown content with signed
PDF and Markdown links after success. It does not retry job creation.
Status polling retries at most twice after the initial read, and only for transport failures, timeouts, and HTTP 408/425/429/5xx responses. Authorization failures and invalid response schemas fail immediately.

The default MCP path supports only the secured report API contract over HTTPS with a bearer token.
Legacy unauthenticated report endpoints are disabled by default.

For local integration checks only, the test-console adapter can be enabled with
`LEAF_REPORT_GENERATION_TEST_HTTP=true` and `LEAF_REPORT_GENERATION_URL=http://54.218.143.104:8081`.
It is accepted only when `NODE_ENV` is `development` or `test`, or when
`LEAF_REPORT_GENERATION_TEST_HTTP_LOCAL_ONLY=true` is set for the existing loopback-only local
Compose runtime. It accepts no token and is hard-limited to that exact origin. The test-console
derives the report type from the inclusive date range; the MCP compares
the returned type with the requested type before returning artifacts. This endpoint reads real
source data and is unauthenticated, so do not enable it for a customer deployment or use it as a
production data path. Its monthly route produces the complete Hillcrest monthly report only.

The production report service must be deployed with `REPORT_API_TOKEN` and
`REPORT_ARTIFACT_SIGNING_SECRET` (each at least 32 characters). Job creation, listing and status
polling require bearer authentication. Artifact URLs are short-lived signed links; the MCP fetches
Markdown during the authorized request and returns the links for both output formats. Do not point
the MCP at the legacy unauthenticated test service: it does not implement this authenticated
contract. Configure the MCP URL and token only after the secured report-service version is deployed.
