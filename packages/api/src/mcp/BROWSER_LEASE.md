# Local browser authorization lease

The local Hub's authorization interval defaults to one hour. The process-owned
environment setting `CAPABILITY_HUB_LOCAL_BROWSER_RUN_LEASE_MS` can shorten it
for real-time local acceptance, from 1,000 to 3,600,000 ms. Invalid settings fail
startup; no browser request or model tool can change the interval. Both initial
authorization and each approved renewal use the same configured interval.
An explicit run hard deadline remains a cap that renewal cannot extend.

This is separate from the Engine's resource inactivity setting
`BROWSER_SESSION_IDLE_TIMEOUT_MS`, which defaults to 1,800,000 ms. Resource
inactivity starts after an action completes, pauses while actions run, and resets
on actual action/control activity. Viewer frames, status reads and authorization
renewals do not reset it. Hide disconnects the Viewer stream and retains the
browser; Close ends the browser after user confirmation.

Before renewal, the server must freshly verify the owner's account, Browser use
permission and, when bound, conversation access. Before a chat exists, the exact
unbound `browser_ui` owner/run/session can renew using an explicit signed
`conversation_binding: unbound` and `conversation_id: null`; no identifier is
invented. A bound run cannot renew with unbound context, and renewal never binds
or changes its conversation. The Hub must authorize the exact live
run/source/session and expected lease. Engine acknowledges the same renewal ID
and deadlines before runtime/registry deadlines and timers can advance. An
uncertain acknowledgement is retried with the same renewal ID and a fresh signed
grant; it must not create a replacement session or silently claim success.

An initially unbound UI run uses the server-only `bindBrowserRunConversation`
port after fresh conversation-access verification. Its first binding compares
tenant, actor, run, policy and lease; same-value retries are idempotent and
rebinding to another conversation is refused. Registry and runtime must update
only after the Hub acknowledges that binding.

Short configured-interval acceptance must be reported as such. Restore default
settings after testing; it does not prove that a full thirty-minute inactivity
period or one-hour authorization period was observed in real time.
