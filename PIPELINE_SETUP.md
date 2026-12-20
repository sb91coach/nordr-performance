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

## Follow-up emails and reports (migration 012)

On `/admin/enquiries`, open an enquiry to get:

- **Quick review**: the analysis written when the enquiry arrived (priority, fit, watch-outs, questions for the call). Internal only.
- **Request a follow-up call**: a drafted email you can edit, preview and send. It goes to the enquirer from the NORDR address, replies come back to contact@, and a blind copy lands in the contact@ inbox.
- **Build report**: for coaching enquiries a *Performance Map* (where they are, where they want to get to, what is in the way, what you would set out to do, recommended tier); for organisations an *Initial Performance Review* (context, what they told you, early observations, opportunities, proposed first step). Written by Claude when `ANTHROPIC_API_KEY` is set (using their answers, your internal notes and anything you type into "Anything to emphasise"), otherwise from the answers by rules. Edit every section, save the draft, preview, then send.

Every send needs two clicks (Send, then Yes, send). Sending a call request or report moves a New or Reviewing enquiry to Contacted, and the tracker shows **Followed up** and **Report** columns, with filters for "Not followed up yet" and "No report sent".

Setup: run `supabase/migrations/012_enquiry_reports.sql` in the Supabase SQL Editor once. No new Vercel settings are needed.
