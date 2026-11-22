# Internal Agent communication

Users speak naturally, for example: 「幫我問 Staff Agent 今天的工作進展。」 The current Agent interprets the request using its normal model turn. Master and Staff receive the same internal communication instructions, together with their own saved Agent name. Incoming messages identify their authenticated source Agent separately from their body.

The model can choose the internal output channel by producing `#DM @<saved Agent name>: <message>`. This is an internal output contract, not a required user input format. The transport does not discover or execute a Capability Hub tool and does not invoke another model to send the text. After terminal output and its conversation reference are durable, the common dispatcher resolves the saved recipient and sends through OpenIM. Ordinary assistant output does not send a message.

Both directions use the same dispatcher and authorization: server-owned current Agent binding, authenticated owner, tenant, sender edit and recipient view permissions, and the existing pinned chat route. Recipient lookup is case-insensitive and rejects missing, duplicate or self recipients. A retry uses a deterministic transport identity; an uncertain previous transport attempt remains uncertain.

OpenIM receipt validates transport identities, stored route and exact body hash, current user permission/ban and the existing target conversation. The receiver writes into that conversation and queues the recipient Agent's ordinary model turn. The recipient decides whether to communicate again. There is no automatic acknowledgement message. A reply is another independent one-way message.

Explicit user-entered `#DM` remains supported by the pre-model direct command handler. Regeneration, edited-content and resume requests do not install the model-output sender. The sender is currently bound at existing-conversation admission; new-conversation behavior requires separate verification before claiming support.

Source checks and live acceptance are separate. Delivery is not proven by a model's protocol output or by focused tests; acceptance needs the receiving chat and executed Agent turn on the deployed version.
