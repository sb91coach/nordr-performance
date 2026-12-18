# NORDR Performance Enquiry — Setup Guide

The Performance Enquiry lives at `/performance-enquiry` and replaces the external Typeform. This guide covers the few steps that need your own accounts.

The questionnaire works as soon as the code is deployed. Until the steps below are done, submissions are refused with a friendly "please try again or email us" message, so no enquiry is silently lost.

---

## What happens when someone submits

1. The browser sends the answers to `POST /api/performance-enquiry/submit`.
2. The server re-checks every answer against the same questionnaire rules the page uses, plus spam checks (hidden honeypot field, minimum completion time, rate limits).
3. The enquiry is **stored in Supabase first** (`performance_enquiries` table), with a unique reference like `NE-C-261218-7KQ4M` (C = coaching, O = organisational).
4. Two emails are sent through Resend:
   - to NORDR (`contact@nordrperformance.com`): subject `NORDR | New Individual Coaching Enquiry` or `NORDR | New Organisational Consultancy Enquiry`, reply-to set to the respondent
   - to the respondent: a short acknowledgement with their reference
5. Each email's delivery status is saved on the row. Anything that failed is retried by a daily job (up to 6 attempts).
6. The respondent only sees the completion screen once the server confirms the enquiry was stored. If the database is unreachable, the server falls back to sending the business email directly; if that also fails, the respondent sees an error and a retry button, and their answers stay in the browser.

Duplicate submissions (double clicks, retries) are recognised and return the original reference without sending emails twice.

---

## 1. Run the database migration (Supabase, 2 minutes)

1. Open your NORDR website Supabase project → **SQL Editor** → **New query**.
2. Paste the whole of `supabase/migrations/005_performance_enquiries.sql`.
3. Click **Run**. It is safe to run again.

This creates the `performance_enquiries` table and the `create_performance_enquiry` function. If you have the admin workbench (migration 004), admins can read enquiries; the public cannot.

## 2. Set up Resend for email (free plan)

Resend's free plan covers 3,000 emails a month (100 a day), which is plenty for enquiries. No payment details are needed.

1. Create an account at [resend.com](https://resend.com).
2. **Domains → Add domain** → `nordrperformance.com`. Choose the EU (Ireland) region if offered.
3. Resend shows 3–4 DNS records (an MX and TXT record on a `send` subdomain for SPF, and a TXT `resend._domainkey` record for DKIM; optionally a DMARC TXT record). Add them exactly as shown wherever the domain's DNS is managed (your domain registrar, or Vercel if Vercel manages the DNS).
   - These records sit on subdomains, so they **do not** affect your existing `contact@nordrperformance.com` mailbox.
   - If a DMARC record already exists for the domain, keep the existing one.
4. Wait for Resend to show the domain as **Verified** (usually minutes, up to a few hours).
5. **API Keys → Create API key** with "Sending access" only. Copy it.

## 3. Add environment variables in Vercel

Vercel → the NORDR website project → **Settings → Environment Variables** (Production, Preview and Development):

| Name | Value |
|---|---|
| `RESEND_API_KEY` | the key from step 2 |
| `ENQUIRY_FROM_EMAIL` | `NORDR Performance <enquiries@nordrperformance.com>` (any address on the verified domain) |
| `ENQUIRY_NOTIFY_EMAIL` | `contact@nordrperformance.com` (or a comma-separated list) |
| `CRON_SECRET` | any long random string (e.g. from a password manager) |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are already set for the System Check and are reused.

Then **Redeploy**.

## 4. Test

1. Open `https://nordrperformance.com/performance-enquiry` and submit one test enquiry per pathway, using an email address you can read.
2. Check `contact@nordrperformance.com` for the notification, and your test inbox for the acknowledgement (look in junk the first time).
3. In Supabase → Table Editor → `performance_enquiries`, confirm the rows, and that `notification_status` and `acknowledgement_status` say `sent`.
4. Delete the test rows afterwards if you like.

---

## Changing questions, prices and budgets

- **Prices, service descriptions and budget options:** `assets/performance-enquiry-settings.js`. Currently BASE £129, PRECISION £159, EDGE £199 per month.
- **Questions, options and branching:** `assets/performance-enquiry-questions.js`. Each question keeps its spec ID (A01, B07a, C23…). The page, server validation and emails all read this one file.

## Retry job

`/api/performance-enquiry/retry` runs daily at 08:00 UTC through Vercel Cron (the Hobby plan allows one run per day). You can also trigger it by hand:

```
curl -H "Authorization: Bearer YOUR_CRON_SECRET" https://nordrperformance.com/api/performance-enquiry/retry
```

## Privacy

- No medical, health or identifiable employee data is requested; helper text asks respondents not to include it.
- Under-18s are stopped after the age question and asked to have a parent or guardian email NORDR. Nothing is sent.
- Privacy acknowledgement is required; marketing consent is a separate, unticked, optional box. Both are stored with timestamps and the privacy notice version (`2026-12-v2`).
- System Check results only travel into an enquiry if the person ticks the sharing box on their System Snapshot, and the server only links them if the email matches the System Check record.
- IP addresses are never stored; only a salted fingerprint for rate limiting.
- Decide how long to keep enquiry records (for example 24 months after last contact) and delete older rows periodically. The privacy notice currently says "only for as long as needed".

## Local testing

```
npm test          # all tests, no credentials needed
npm run dev       # http://localhost:3000 with the /api functions
```
