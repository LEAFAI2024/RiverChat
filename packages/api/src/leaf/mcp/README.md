# LEAF report-generation tool

`leaf_generate_report` is installed on authenticated LEAF assistant requests only when
`LEAF_WORK_ASSISTANT_TOOLS=true`, `LEAF_ALL_MCP_TOOLS=true`, `LEAF_WORK_MCP_URL` and
`LEAF_REPORT_GENERATION_URL` plus production token (unless the temporary test mode below is enabled).
The production report service URL must use HTTPS and its token must be at least 32 characters. The tool checks the
current user's work-order read right and Group membership before sending a report request. The user
supplies the inclusive date range; the tool creates one report job, polls only that job, and returns
Markdown content with signed PDF and Markdown links after success. It does not retry job creation.

The temporary HTTP test-console contract is exercised only by isolated unit tests. It is not
available through authenticated assistant runtime configuration: `LEAF_REPORT_GENERATION_TEST_HTTP`
does not enable or alter the runtime tool. The runtime installs `leaf_generate_report` only when
both `LEAF_REPORT_GENERATION_URL` and `LEAF_REPORT_GENERATION_TOKEN` are configured, and the
service URL must use HTTPS. The source-specific `/report-generation/jobs` contract, including any
Group/date report-type conventions, is not treated as the production report API contract.

The production report service must be deployed with `REPORT_API_TOKEN` and
`REPORT_ARTIFACT_SIGNING_SECRET` (each at least 32 characters). Job creation, listing and status
polling require bearer authentication. Artifact URLs are short-lived signed links; the MCP fetches
Markdown during the authorized request and returns the links for both output formats. Do not point
the MCP at the legacy unauthenticated test service: it does not implement this authenticated
contract. Configure the MCP URL and token only after the secured report-service version is deployed.
