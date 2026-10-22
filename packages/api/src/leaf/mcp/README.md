# LEAF report-generation tool

`leaf_generate_report` is installed on authenticated LEAF assistant requests only when
`LEAF_WORK_ASSISTANT_TOOLS=true`, `LEAF_ALL_MCP_TOOLS=true`, `LEAF_WORK_MCP_URL` and
`LEAF_REPORT_GENERATION_URL` are configured. It checks the current user's work-order read right
and Group membership before sending a report request. The user supplies the inclusive date range;
the tool creates one report job, polls only that job, and returns Markdown content with PDF and
Markdown links after success. It does not retry job creation.

The report-generation API documentation currently lists `http://54.218.143.104:8081` as a
temporary test service. That exact host is accepted over HTTP for testing; other configured
destinations must use HTTPS. The API's OpenAPI document declares no authentication scheme and its
job-status response does not include a Group identifier. The tool therefore keeps job creation,
polling, and artifact retrieval inside one authorized invocation and never accepts a caller-supplied
job ID. Do not configure this unauthenticated test service for production use; production release
requires the report service to provide authenticated access and a verified tenant/Group contract.
