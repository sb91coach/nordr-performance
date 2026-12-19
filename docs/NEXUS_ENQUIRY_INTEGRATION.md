# Performance Enquiry → NORDR NEXUS integration

**Status: prepared, not connected.** Nothing here assumes NORDR NEXUS is running. Both mechanisms below are off until their environment variables are set, and the enquiry system works fully without them.

Routing intent:

| Enquiry type | NEXUS agent | Role |
|---|---|---|
| `individual` | `FORGE` | Coaching Manager |
| `organisational` | `VECTOR` | Consultancy Manager |

Every enquiry carries this in `routing`, and the database row stores it in `routed_to_agent` / `routed_to_role`.

---

## Option A — Push (webhook from the website to NEXUS)

Set on the website's Vercel project:

- `NEXUS_ENQUIRY_WEBHOOK_URL` — e.g. `https://nordr-nexus.vercel.app/api/integrations/performance-enquiry`
- `NEXUS_ENQUIRY_WEBHOOK_SECRET` — a long random string shared with NEXUS

After each enquiry is stored (and on the daily retry for failures), the website sends:

```
POST <NEXUS_ENQUIRY_WEBHOOK_URL>
Content-Type: application/json
X-NORDR-Event: performance_enquiry.created
X-NORDR-Timestamp: <unix seconds>
X-NORDR-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>" using the secret>
Idempotency-Key: <reference>
```

NEXUS should:

1. Recompute the signature over `timestamp + "." + rawBody` and compare in constant time.
2. Reject timestamps more than 5 minutes old.
3. Treat `reference` as the idempotency key (the same enquiry may be delivered more than once).
4. Return any 2xx to acknowledge. Non-2xx is retried daily, up to 6 attempts. Status is recorded in `nexus_sync_status`.

## Option B — Pull (NEXUS polls the website)

Set `NEXUS_ENQUIRY_EXPORT_TOKEN` on the website project, then:

```
GET /api/performance-enquiry/nexus-export?since=2026-12-01T00:00:00Z&limit=50
Authorization: Bearer <NEXUS_ENQUIRY_EXPORT_TOKEN>
```

Returns `{ ok, schema, schema_version, count, next_since, items: [...] }`, oldest first. Pass `next_since` back as `since` to page. Returns 404 while the token is unset.

---

## Data structure (`nordr.performance_enquiry`, version 1.0)

```json
{
  "schema": "nordr.performance_enquiry",
  "schema_version": "1.0",
  "enquiry_id": "uuid",
  "reference": "NE-O-261218-7KQ4M",
  "submitted_at": "2026-12-18T18:40:00.000Z",
  "enquiry_type": "individual | organisational",
  "enquiry_type_label": "Individual Coaching | Organisational Consultancy",
  "support_type": "individual_coaching | organisational_consultancy | workshops_education | research_collaboration | technology_systems | other",
  "support_type_label": "Workshops and professional education",
  "enquiry_status": "new | in_review | contacted | discovery_booked | proposal_sent | converted | closed | spam",
  "routing": { "agent_id": "VECTOR", "role": "Consultancy Manager", "division": "consultancy" },
  "contact": {
    "full_name": "Jordan Lee",
    "email": "jordan@example.com",
    "phone": "+44 7700 900123",
    "location": "Manchester",
    "organisation": "Example Fire and Rescue",
    "job_title": "Head of Wellbeing",
    "organisation_website": "https://example.org",
    "preferred_contact_method": "email | telephone | video_consultation",
    "preferred_contact_times": "Weekday mornings; Weekends"
  },
  "responses": [
    { "id": "C07", "section": "Organisational requirements", "question": "What areas of human performance support are you interested in?",
      "value": ["workforce_readiness"], "other": null, "answer": "Workforce readiness" }
  ],
  "objectives": "text summary",
  "service_requirements": "text summary",
  "budget_range": "£15,000-£30,000",
  "anticipated_start": "Within three months",
  "referral_source": "LinkedIn",
  "consent": {
    "privacy_acknowledged": true,
    "privacy_notice_version": "2026-12-v2",
    "privacy_acknowledged_at": "ISO timestamp",
    "marketing_consent": false,
    "marketing_consent_at": null,
    "system_check_share_consent": false,
    "system_check_share_consent_at": null
  },
  "system_check": null,
  "email_delivery": {
    "notification_status": "pending | sent | failed | not_configured",
    "notification_sent_at": "ISO timestamp",
    "acknowledgement_status": "pending | sent | failed | not_configured",
    "acknowledgement_sent_at": "ISO timestamp"
  }
}
```

`responses[].id` uses the questionnaire spec IDs (A01–A04, B01–B25, C01–C28, D01–D04). `value` is the machine value; `answer` is the human-readable text. When an Org System Check is shared with permission, `system_check` holds `{ submission_id, summary: { dimensions, priorities } }`.

Marketing consent must be respected downstream: do not add anyone with `marketing_consent: false` to marketing lists.

## Suggested NEXUS side (not built)

- A `POST /api/integrations/performance-enquiry` route that verifies the signature, upserts into `leads` (source `website_enquiry`, division from `routing.division`), and records an `activity_events` row for `FORGE` or `VECTOR` with `status: planned` and `next_action: "Review enquiry <reference>"`.
- Store the raw payload for audit.
