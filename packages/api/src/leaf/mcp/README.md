# LEAF report-generation tool

`leaf_generate_report` is installed on authenticated LEAF assistant requests when the work-assistant
and MCP tools are enabled. The date-range source API is disabled unless
`LEAF_REPORT_GENERATION_SOURCE_API=true` is set. It uses the existing LEAF API at
`http://54.218.143.104:8081`; `LEAF_REPORT_GENERATION_URL` can select the source URL, which must
still match that exact origin. In production, also set
`LEAF_REPORT_GENERATION_SOURCE_API_LOCAL_ONLY=true` and configure `LEAF_PUBLIC_ORIGIN` to a loopback
origin. Development and test runtimes need only the explicit source API enable flag.
The date-range API is the service's existing Report V2 API: it selects daily, weekly, or complete
monthly output from the inclusive date range and returns API-provided Markdown and PDF file URLs.
It does not accept a report type in the request body. Its monthly route produces only the complete
Hillcrest report for Group 764; monthly management-summary is available only through the secured
HTTPS report service. The configured source host is restricted to its exact HTTP origin.

The tool checks the current user's work-order read right and Group membership before sending a
report request. For the secured API, the user supplies an explicit report type and inclusive date
range. Supported secured report types are
`ai_manager_daily_operations_report`, `ai_manager_weekly_operations_report`,
`hillcrest_monthly_management_summary`, and `hillcrest_monthly_complete_operations_report`.
Hillcrest monthly reports require Group 764 and an exact calendar month. The tool creates one
report job with that explicit type, polls only that job, and returns Markdown content with signed
PDF and Markdown links after success. It does not retry job creation.
Status polling retries at most twice after the initial read, and only for transport failures, timeouts, and HTTP 408/425/429/5xx responses. Authorization failures and invalid response schemas fail immediately.

The date-range API is exposed over plain HTTP without upstream authentication; the MCP's Group and
user authorization is enforced before each call, but the source connection itself is not encrypted.
For the secured report service, set `LEAF_REPORT_GENERATION_URL` to its HTTPS origin and
`LEAF_REPORT_GENERATION_TOKEN` to its bearer token (at least 32 characters). That service supports
signed artifact URLs, job listing and status polling under bearer authentication. The MCP fetches
Markdown during the authorized request and returns links to both output formats.
