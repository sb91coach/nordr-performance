# Client pipeline setup

What this adds:

- **/admin/enquiries**: every Performance Enquiry with a stage (New, Reviewing, Contacted, Call booked, Offer sent, Won, Nurture, Lost / closed), next action, follow-up date and notes. The top of the page shows progress against the targets: 4 to 10 coaching clients a month and 1 to 2 consultancy projects a quarter.
- **Offer email**: on a coaching enquiry, pick the tier and press *Copy offer email*. It includes that tier's FITR sign-up link (clients pay through FITR's checkout).
- **Daily follow-up email** (weekdays, 07:00 UK in winter, 08:00 in summer) to contact@ listing leads with no reply after one working day, follow-up dates reached, and offers with no answer after 3 days. Nothing is sent on days with nothing due.
- **Clearer next step** for enquirers: the thank-you screen and confirmation email now say NORDR will be in touch within one working day to arrange a short call.

## One-time setup

1. **Admin sign-in** (if not done): follow `ADMIN_SETUP.md` steps 1 to 6. This runs migration 004 and adds `SUPABASE_ANON_KEY` in Vercel.
2. **Run `supabase/migrations/009_enquiry_pipeline.sql`** in the Supabase SQL Editor. Safe to run again.
3. **FITR links**: each tier's FITR program link goes in `funnel.paymentLinks` in `assets/performance-enquiry-settings.js`. EDGE (FITR T1) is set. Add BASE once FITR T3 is live, and PRECISION once FITR T2's price matches the site (or send them to Claude to add).
4. **Optional booking page**: if you ever use Cal.com or Calendly, paste the link into `funnel.bookingUrl` in the same file. A *Book your call* button then appears on the thank-you screen and in the confirmation email.

The follow-up email uses the existing `CRON_SECRET`, `RESEND_API_KEY` and `ENQUIRY_NOTIFY_EMAIL`, so no new Vercel variables are needed.
