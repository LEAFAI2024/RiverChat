# RiverChat Personal Calendar

**Module owner:** Calendar / D3
**Common Hub integration:** K
**State:** Module contract implemented in this batch; common Hub registration, deployment, and acceptance remain separate gates.

All capabilities operate only on the authenticated user's personal RiverChat Calendar. They do not
read or modify Google Calendar, LEAF Tasks, Work Orders, or Facility Bookings.

| Capability ID | Action | Hub authorization | RiverChat API implementation | Local Agent tool |
| --- | --- | --- | --- | --- |
| `rc.calendar.personal.read` | List events | `LEAF_CALENDAR`: `USE` + `READ` | `GET /api/calendar?from&to&cursorStart&cursorId` | `leaf_calendar_list_appointments` |
| `rc.calendar.personal.create` | Create event | `LEAF_CALENDAR`: `USE` + `CREATE` | `POST /api/calendar` | `leaf_calendar_set_appointment` |
| `rc.calendar.personal.update` | Update event | `LEAF_CALENDAR`: `USE` + `UPDATE` | `PATCH /api/calendar/:id` | `leaf_calendar_update_appointment` |
| `rc.calendar.personal.delete` | Delete event | `LEAF_CALENDAR`: `USE` + `DELETE` | `DELETE /api/calendar/:id` | `leaf_calendar_delete_appointment` |

The API route is the canonical HTTP implementation for each action. The Agent tools call the same
calendar methods with the authenticated user's server-derived user and tenant scope. Each invocation
first asks the request-scoped Capability Hub outbound gate to authorize the capability, then checks
the current Calendar role permission again at the module boundary. A Hub grant does not replace the
Calendar permission check.

## Contract and safety

- Reads require an ISO date-time range with `from < to`, spanning no more than 366 days.
- A read returns at most 500 events and may include `nextCursor`. Continue with the same range and
  both cursor fields until no cursor is returned before claiming the result is complete. A page is
  not a complete calendar listing when `nextCursor` exists.
- No get-by-ID API exists. Update and delete require an event ID and the exact revision from a
  recent read; a stale revision returns a conflict and does not overwrite newer data.
- Create requires an explicit title, start, end, and IANA timezone. The server derives the
  idempotency request ID from the trusted tool-call ID; retries with the same ID replay the original
  result, and reuse with different event contents conflicts.
- The API and local Agent tool are two implementations of the same action and share one capability
  ID. The local LangChain tool is not an independent MCP server; no Calendar MCP server is currently
  declared by this module.
- Discovery, invocation, deployment, and user acceptance are separate states. The module resolver
  describes these actions, but K's catalog/outbound wiring must register and dispatch them before
  they are available to agents.

## Source references

- API handlers: [`packages/api/src/calendar/handlers.ts`](../../../packages/api/src/calendar/handlers.ts)
- HTTP routes: [`api/server/routes/calendar.js`](../../../api/server/routes/calendar.js)
- Calendar persistence methods: [`packages/data-schemas/src/methods/calendar.ts`](../../../packages/data-schemas/src/methods/calendar.ts)
- Module tools and resolvers: [`packages/api/src/leaf/calendar/assistant-tools.ts`](../../../packages/api/src/leaf/calendar/assistant-tools.ts)
