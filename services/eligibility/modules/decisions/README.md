# Eligibility decisions

Additive composition leaves: `routes.py:router` and `migrations/L19_0001_decisions.sql`. The registered module depends on consent migrations. Current reads, decision writes, evidence reads, assignment changes and withdrawal serialize on the consent row.

The adapter locks the consent row in the same transaction as review, prepare, consume and revoke. The existing withdrawal update takes that row lock before becoming pending. All paths derive effectiveness from current consent, never stored grant status alone. A successful consume records authorization once, not evidence of production, payment or completion. Integrating consumers must atomically bind their command to that consume receipt and the producer invalidation fence.

Decision state and command receipts commit together. Bounded current-provider outages create no successful receipt. Corrections append immutable history; subsequent review supersedes current authority without deleting previous verdicts. Private explanations stay in the service database and are excluded from responses.
