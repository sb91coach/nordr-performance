/*
 * NORDR Performance Enquiry: configurable website settings.
 *
 * Edit this file to change coaching services, prices, descriptions and budget
 * options. The questionnaire, the review screen, the server-side validation
 * and the notification emails all read from here, so nothing else needs to
 * change. Prices are shown to respondents as guidance only; nothing in the
 * enquiry is a binding quotation.
 */
(function (root, factory) {
  var def = factory();
  if (typeof module === 'object' && module.exports) module.exports = def;
  else root.NORDREnquirySettings = def;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  return {
    // Shown on the welcome screen.
    estimatedTime: '5-7 minutes',

    currency: 'GBP',

    // Client pipeline (funnel) settings. Safe to be public: none of this is secret.
    funnel: {
      // What the enquirer is promised on the thank-you screen and in the
      // confirmation email.
      replyPromise: 'within one working day',
      // Optional online booking page (Cal.com, Calendly...). When set, a
      // "Book your call" button appears on the thank-you screen and in the
      // confirmation email. Leave empty for none.
      bookingUrl: '',
      // FITR program sign-up links, one per tier. Clients subscribe and pay
      // (via FITR's Stripe checkout) at these links, then train in the Fitr app.
      // Used by the "Copy offer email" button in /admin/enquiries. Only add a
      // link when that FITR program is live and its price matches the tier
      // price above, because the offer email quotes the price from this file.
      //   EDGE      = FITR "NORDR Performance Coaching - T1" (£199)
      //   PRECISION = FITR "NORDR Performance Coaching - T2" (£159; Sam updating FITR from £145)
      //   BASE      = FITR "NORDR Performance Coaching - T3" (£129, draft)
      paymentLinks: {
        base: '',
        precision: 'https://app.fitr.training/p/155388',
        edge: 'https://app.fitr.training/p/129195'
      },
      // Targets shown in /admin/enquiries (set by Sam, 19 Dec 2026).
      targets: {
        coachingPerMonth: { min: 4, max: 10 },
        consultancyPerQuarter: { min: 1, max: 2 }
      },
      // Daily reminder rules (days).
      followUp: {
        replyWithinDays: 1,
        offerChaseAfterDays: 3
      }
    },

    // B21 service cards. Keep the codes stable; change anything else freely.
    coachingServices: [
      {
        value: 'base',
        name: 'BASE',
        price: 129,
        period: 'per month',
        summary: 'The structure. A programme built around your goals, reviewed and progressed every 8 weeks.',
        description: 'For people who train on their own and want professional direction.'
      },
      {
        value: 'precision',
        name: 'PRECISION',
        price: 159,
        period: 'per month',
        summary: 'The structure, tuned to you. Fully individual programming, reviewed every 4 weeks so it adapts as your training, recovery and life change.',
        description: 'For people who need more tailoring and quicker changes.'
      },
      {
        value: 'edge',
        name: 'EDGE',
        price: 199,
        period: 'per month',
        summary: 'Coached every week. Individual coaching with weekly check-ins and programme changes, and the closest monitoring of how you are responding.',
        description: 'For people with a goal, event or season where the details matter.'
      },
      {
        value: 'unsure',
        name: 'UNSURE',
        price: null,
        period: '',
        summary: 'I would like guidance on the most appropriate coaching option.',
        description: ''
      }
    ],

    // B22
    individualBudgets: [
      { value: 'under_100', label: 'Under £100' },
      { value: '100_150', label: '£100-£150' },
      { value: '150_200', label: '£150-£200' },
      { value: '200_plus', label: '£200+' },
      { value: 'discuss', label: 'Open to discussing the appropriate level of support' }
    ],

    // C23
    organisationalBudgets: [
      { value: 'under_1k', label: 'Under £1,000' },
      { value: '1k_5k', label: '£1,000-£5,000' },
      { value: '5k_15k', label: '£5,000-£15,000' },
      { value: '15k_30k', label: '£15,000-£30,000' },
      { value: '30k_50k', label: '£30,000-£50,000' },
      { value: '50k_plus', label: '£50,000+' },
      { value: 'not_established', label: 'Budget not yet established' },
      { value: 'discuss', label: 'Prefer to discuss' }
    ]
  };
});
