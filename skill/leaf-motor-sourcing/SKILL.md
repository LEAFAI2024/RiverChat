---
name: leaf-motor-sourcing
description: Find suppliers for a motor or replacement component using a supplied model or authorized ERP and work records, compare specifications and local availability, and provide purchase research with traceable sources.
---

Find suitable suppliers for the user's component and location. Use the current tool catalog and input schemas to choose ERP, work-record, search and browser tools.

## Establish the component

Use the model supplied by the user, or retrieve it from the authorized ERP/asset or Work Order record. Keep the exact source ID and model text. Separate manufacturer/model, power, voltage, phase, frequency, speed, dimensions, mounting and other applicable requirements. Ask about an ambiguous model or missing requirement that affects compatibility.

LEAF tools such as `get_work_orders`, `get_eqp_items_by_group`, `get_vendors_by_group` and `get_vendor_users_by_vendor` may contribute records. An equipment-item catalog is not automatically an ERP motor master: inspect the result before using it as the model authority. A summary-only Work Order may not contain the required model. If ERP access is unavailable but the user has supplied a complete model, proceed with that model and identify its provenance.

## Research suppliers

Resolve "nearby" from the user's known site or location and requested service area. Search the web and inspect supplier/product pages through the provided search or user-controllable browser tools. Prefer manufacturer specifications for compatibility and supplier pages for the seller's claims. Retain source URLs and observation times. Use authenticated LEAF supplier records where useful, alongside public sources.

Compare exact model matches separately from proposed substitutes. For each candidate report the supported specifications, supplier, location or delivery coverage, contact route, and quoted currency, tax, quantity and lead time where stated. Label advertised stock and prices as observed claims; use "not stated" or "requires confirmation" when the source does not establish them. Do not treat a search snippet as proof of compatibility or current inventory.

If suppliers offer conflicting specifications, retrieve better evidence or discuss the uncertainty with the user. Recommend the best-supported candidates and explain the practical tradeoffs. A verified absence of matches is a valid research result; preserve the search scope and remaining alternatives.

## Record and deliver

Retain the requested specification, sources checked, candidate comparison, open questions and final recommendation through the host's work-record mechanism when available. Deliver a concise comparison with direct source links; produce a document if requested. Preserve enough evidence to resume without repeating completed research unnecessarily.

Supplier contact, quotation requests, purchases and changes to LEAF records follow the user's authorization and the source system's permissions. Research and recommending a supplier do not by themselves authorize those actions.
