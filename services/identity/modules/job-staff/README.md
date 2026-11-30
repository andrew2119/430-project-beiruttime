# Job staff

Service operations asks Identity which people may currently handle one business's jobs.

`GET /internal/v1/businesses/{business_id}/job-staff` answers only a signed `service-operations` service token addressed to `identity`.
It lists active accounts that hold an unrevoked `business.jobs.write` grant for that business, with their display names.
A business that is no longer active answers an empty list with `active: false`; an unknown business answers 404.
The same grants decide the signed-in principal's permissions, so this list and a member's own access always agree.
